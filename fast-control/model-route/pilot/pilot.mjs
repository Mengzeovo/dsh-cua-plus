import { buildPilotGrant, slotDescriptor } from './plan.mjs'
import { classifyStepVerification } from './egress.mjs'

const VALID_SETTLE_OUTCOMES = new Set(['proposal', 'refused', 'failed', 'invalid-output', 'timeout', 'cancelled', 'unknown'])
// 仅用于满足 02 管理器“非主模型参数”校验的哨兵值：不注册任何适配器、不发起请求，绝不代表原主会话不变证据。
const NON_SELF_SENTINEL = Object.freeze({ provider: 'pilot-nonself-sentinel', model: 'non-invoked-sentinel' })

/**
 * 按预登记顺序执行一路候选：S1 两次（同一会话）→ 新情境 S2 一次（新会话）。
 * 每次 judge 前先持久 reserveStep：一旦预留即永久占用名额，失败/超时/取消/异常均不退还、不补发。
 * 槽位 stepId 只由 routeKey 与槽位序号决定，切换火山产品或重开进程都不能重放同一槽位。
 */
export async function runPilotSequence({ service, ledger, target, mainRoute = NON_SELF_SENTINEL, preflightStep, slotGate, signal, now = () => Date.now() }) {
  const routeKey = target.routeKey
  const grant = buildPilotGrant(target, now())
  const routeCountBefore = ledger.routeCounts()[routeKey] ?? 0
  const totalAdmittedBefore = ledger.totalAdmitted()
  const steps = []
  const skippedSlots = []
  let stopReason = 'COMPLETED'
  let sessionA = null
  let runCounter = 0
  const runTag = now().toString(36).replace(/[^a-z0-9]/gi, '') || '0'
  const closeSessionA = () => {
    if (sessionA) { try { sessionA.close() } catch {} sessionA = null }
  }

  try {
    if (ledger.isHalted()) {
      stopReason = 'LEDGER_HALTED'
    } else if (routeCountBefore > 0) {
      // 该路线已有任意预留记录（成功/失败/撤销/中断/部分完成）：绝不重开续跑，避免冒充完整连续两连判。
      for (let s = 0; s < 3; s++) {
        const id = slotDescriptor(routeKey, s).stepId
        if (ledger.hasStep(id)) {
          const prev = ledger.getStep(id)
          skippedSlots.push({ slotIndex: s, stepId: id, reasonCode: 'SLOT_ALREADY_RECORDED', priorState: prev?.state ?? 'unknown' })
        }
      }
      stopReason = 'ROUTE_ALREADY_ATTEMPTED_NO_RESUME'
    } else {
      for (let slotIndex = 0; slotIndex < 3; slotIndex++) {
        if (signal?.aborted) { stopReason = 'SIGNAL_ABORTED'; break }
        const d = slotDescriptor(routeKey, slotIndex)
        if (ledger.hasStep(d.stepId)) { stopReason = 'SLOT_STATE_CONFLICT'; break }
        if (ledger.isHalted()) { stopReason = 'LEDGER_HALTED'; break }
        if (preflightStep) {
          const preCode = await preflightStep(d)
          if (preCode) {
            ledger.recordSkip({ stepId: `${d.stepId}:skip:${runTag}:${runCounter++}`, routeKey, code: preCode, atMs: now() })
            stopReason = preCode
            break
          }
        }
        try {
          ledger.reserveStep({ stepId: d.stepId, routeKey, attemptIndex: d.attemptIndex, atMs: now() })
        } catch (e) {
          stopReason = typeof e?.code === 'string' ? e.code : 'LEDGER_RESERVE_FAILED'
          break
        }

        let outcome = 'unknown'
        let code = 'PILOT_JUDGE_EXCEPTION'
        let usage = null
        let durationMs = 0
        let proposal = null
        let httpDelta = null
        let threw = false
        const t0 = Date.now()
        let phase = 'begin'
        try {
          if (slotGate?.beginSlot) await slotGate.beginSlot(d.stepId)
          phase = 'judge'
          if (!d.isNewTask) {
            if (!sessionA) sessionA = service.startTask({ taskId: `pilot-s1-${target.provider}-${runTag}`, mainRoute, grant })
            const r = await sessionA.judge(d.input, signal ? { signal } : {})
            outcome = r?.outcome ?? 'unknown'
            code = r?.code ?? 'UNKNOWN'
            usage = r?.usage ?? null
            durationMs = r?.durationMs ?? Math.max(0, Date.now() - t0)
            proposal = r?.proposal ?? null
            httpDelta = Number.isSafeInteger(r?.dedicatedRequests) ? r.dedicatedRequests : null
          } else {
            closeSessionA()
            const s2 = service.startTask({ taskId: `pilot-s2-${target.provider}-${runTag}`, mainRoute, grant })
            try {
              const r = await s2.judge(d.input, signal ? { signal } : {})
              outcome = r?.outcome ?? 'unknown'
              code = r?.code ?? 'UNKNOWN'
              usage = r?.usage ?? null
              durationMs = r?.durationMs ?? Math.max(0, Date.now() - t0)
              proposal = r?.proposal ?? null
              httpDelta = Number.isSafeInteger(r?.dedicatedRequests) ? r.dedicatedRequests : null
            } finally {
              try { s2.close() } catch {}
            }
          }
        } catch {
          threw = true
          outcome = 'failed'
          code = phase === 'begin' ? 'PILOT_SLOT_GATE_FAILED' : 'PILOT_JUDGE_EXCEPTION'
          durationMs = Math.max(0, Date.now() - t0)
        } finally {
          if (slotGate?.endSlot) { try { slotGate.endSlot(d.stepId) } catch {} }
        }
        const safeOutcome = VALID_SETTLE_OUTCOMES.has(outcome) ? outcome : 'unknown'
        const obs = slotGate?.observe ? slotGate.observe(d.stepId) : null
        const stepHttpAttempts = obs ? obs.httpAttempts : httpDelta
        const requestConfigVerified = obs ? obs.requestConfigVerified === true : false
        const verificationState = classifyStepVerification({
          outcome: safeOutcome, httpAttempts: stepHttpAttempts ?? 0, httpStatus: obs?.httpStatus ?? null,
          returnedModel: obs?.returnedModel ?? null, requestConfigVerified, networkError: obs?.networkError === true,
        }, target.model)
        const possiblyDispatched = obs ? obs.httpAttempts > 0 : threw ? true : httpDelta !== null ? httpDelta > 0 : safeOutcome !== 'refused'
        ledger.settleStep({
          stepId: d.stepId, atMs: now(), outcome: safeOutcome, code, possiblyDispatched,
          usage, durationMs, proposalKind: proposal?.kind, proposalIndex: proposal?.candidateIndex,
        })
        steps.push({
          slotIndex, stepId: d.stepId, outcome: safeOutcome, code,
          durationMs, usage: usage ? { inputTokens: usage.inputTokens ?? null, outputTokens: usage.outputTokens ?? null } : null,
          proposalKind: proposal?.kind ?? null, candidateIndex: Number.isSafeInteger(proposal?.candidateIndex) ? proposal.candidateIndex : null,
          matchesExpected: proposal?.kind === 'choose' ? proposal.candidateIndex === d.expectedIndex : null,
          httpAttempts: stepHttpAttempts, possiblyDispatched,
          httpStatus: obs?.httpStatus ?? null, returnedModel: obs?.returnedModel ?? null,
          requestConfigVerified, verificationState, blockedExtraFetches: obs?.blockedExtraFetches ?? 0,
        })
        if (signal?.aborted || safeOutcome === 'cancelled') { stopReason = 'SIGNAL_ABORTED'; break }
        if (safeOutcome !== 'proposal') { stopReason = 'STEP_NOT_PROPOSAL'; break }
      }
    }
  } finally {
    closeSessionA()
  }

  return {
    routeKey, provider: target.provider, model: target.model, reasoningEffort: target.reasoningEffort,
    product: target.product, baseURL: target.baseURL,
    steps, skippedSlots, stopReason,
    routeCountBefore, routeCountAfter: ledger.routeCounts()[routeKey] ?? 0,
    totalAdmittedBefore, totalAdmittedAfter: ledger.totalAdmitted(),
  }
}
