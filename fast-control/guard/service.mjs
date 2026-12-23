// 05 公开受权批内让权任务服务：复用原 Agent 的可信 PTC 子调用、宿主守卫/审批、每步应用授权与原生最终否决。
import { randomUUID } from 'node:crypto'
import {
  BUSINESS_ALLOWED_METHODS, BUSY_CODES, OUTCOME_LABELS, READ_METHODS, RELEASE_METHODS,
  classifyToolFailure, extractErrorCode, isReleaseAction, isTaskBusinessMethod, resolveTerminalState, validateTaskInput,
} from './policy.mjs'
import { PROGRAM_MARKERS, buildPreflightProgram, buildTwoStepProgram } from './program.mjs'

const READ_SET = new Set(READ_METHODS)
const BUSY_SET = new Set(BUSY_CODES)
const UNKNOWN_CODES = new Set(['NATIVE_TIMEOUT', 'NATIVE_CLEANUP'])

const RECOVERY_BASE_ZH = Object.freeze([
  '恢复不会自动发生：必须重新获得应用授权并重新观察目标窗口。',
  '未确认结果或部分派发的步骤禁止整段重放，必须先核对目标窗口实际状态与归属对话框。',
  '任何恢复前重新核对目标 HWND/windowId、窗口实例、前台状态与锁屏状态。',
])

function refusal(code, outcome, extra = {}) {
  const category = extra.stopCategory ?? null
  return {
    outcome,
    outcomeLabel: OUTCOME_LABELS[outcome] ?? outcome,
    stopReason: code,
    stopCategory: category,
    actorKind: extra.actorKind ?? null,
    lastVerifiedStep: 0,
    completedSteps: [],
    notExecutedSteps: extra.notExecutedSteps ?? [1, 2],
    unknownOutcomeSteps: [],
    businessDispatchedCount: 0,
    programDispatchedCount: 0,
    replayCount: 0,
    busyRefused: BUSY_SET.has(code) || code === 'input-busy',
    guardDisarmed: extra.guardDisarmed ?? true,
    guardHookCoverageOk: extra.guardHookCoverageOk ?? true,
    steps: extra.steps ?? [],
    pipelineToolResults: [],
    nativeGuardEvents: [],
    nativeGuard: null,
    foreground: extra.foreground ?? { initialBaselineRoot: null, foregroundChangedSeen: false, source: 'not-executed' },
    cleanup: [],
    recovery: { autoResume: false, conditionsZh: [...RECOVERY_BASE_ZH] },
    provenance: extra.provenance,
  }
}

function parseMarkerLine(result, prefix) {
  const logs = result && !result.isError && result.value && Array.isArray(result.value.logs) ? result.value.logs : []
  for (let i = logs.length - 1; i >= 0; i--) {
    const text = String(logs[i]).replace(/\r?\n$/, '')
    if (text.startsWith(prefix)) {
      try { return JSON.parse(text.slice(prefix.length)) } catch { return null }
    }
  }
  return null
}

export function installFastControlGuard(ctx, options = {}) {
  const enabled = options.enabled === true
  const provenance = Object.freeze({
    kind: options.provenanceKind === 'offline-real-component' ? 'offline-real-component' : 'offline-contract',
    transportLabel: String(options.transportLabel ?? 'unlabeled'),
    realDesktopTested: false,
    realModelTested: false,
    realHumanInterventionTested: false,
  })
  const active = new Map()
  const tools = typeof ctx.get === 'function' ? ctx.get('tools') : undefined
  if (!tools || typeof tools.execute !== 'function') throw new Error('cuaFastGuard 需要宿主 tools 服务')

  const taskFor = exec => {
    const t = active.get(String(exec.rootCallId))
    return t && exec.agent === t.agent && exec.name === 'cua' ? t : null
  }
  const denyDecision = reason => ({
    kind: 'deny',
    reason,
    info: { name: 'FastControlGuard', code: 'BATCH_GUARD_STOPPED' },
  })

  const disposers = []
  if (enabled) {
  if (typeof tools?.guard === 'function') {
    disposers.push(tools.guard(exec => {
      const t = taskFor(exec)
      if (!t) return undefined
      const method = exec.arguments?.method
      const params = exec.arguments?.params ?? {}
      if (isReleaseAction(method, params.direction) || READ_SET.has(method)) return undefined
      if (!isTaskBusinessMethod(method)) {
        t.abort('FORBIDDEN_METHOD_IN_BATCH', 'source-unknown', 'unknown')
        return { reason: 'BATCH_GUARD_STOPPED: FORBIDDEN_METHOD_IN_BATCH', info: { name: 'FastControlGuard', code: 'BATCH_GUARD_STOPPED' } }
      }
      if (params.appHandle !== t.appHandle || String(params.windowId) !== t.windowId) {
        t.abort('TARGET_MISMATCH', 'window-changed', 'unknown')
        return { reason: 'BATCH_GUARD_STOPPED: TARGET_MISMATCH', info: { name: 'FastControlGuard', code: 'BATCH_GUARD_STOPPED' } }
      }
      if (t.localStop || t.taskAbort.signal.aborted || Date.now() >= t.deadlineAt) {
        const reason = t.localStop?.reason ?? (t.taskAbort.signal.aborted ? 'task-aborted' : 'monitor-expired')
        return { reason: 'BATCH_GUARD_STOPPED: ' + reason, info: { name: 'FastControlGuard', code: 'BATCH_GUARD_STOPPED' } }
      }
      return undefined
    }))
  }

  disposers.push(ctx.on('tools/pre-execute', async (exec, next) => {
    const t = taskFor(exec)
    if (!t) return next()
    const method = exec.arguments?.method
    const params = exec.arguments?.params ?? {}
    if (t.preExecute.length < 128) t.preExecute.push({ callId: String(exec.callId), method, windowId: params.windowId ?? null, atMs: Date.now() })

    const businessOrAction = !isReleaseAction(method, params.direction) && !READ_SET.has(method)
    if (!businessOrAction) return next()
    if (!isTaskBusinessMethod(method)) return { kind: 'deny', reason: 'BATCH_GUARD_STOPPED: FORBIDDEN_METHOD_IN_BATCH' }
    if (params.appHandle !== t.appHandle || String(params.windowId) !== t.windowId) {
      t.abort('TARGET_MISMATCH', 'window-changed', 'unknown')
      return { kind: 'deny', reason: 'BATCH_GUARD_STOPPED: TARGET_MISMATCH' }
    }
    if (t.localStop || t.taskAbort.signal.aborted || Date.now() >= t.deadlineAt) {
      return denyDecision('BATCH_GUARD_STOPPED: ' + (t.localStop?.reason ?? 'task-aborted'))
    }

    // 主动查询原生守卫状态：非破坏性状态接口，绝不消费模型 takeWindowActivity 队列。
    const bridge = t.bridge
    let st = null
    try {
      st = await bridge.status({ guardId: t.guardId, signal: AbortSignal.timeout(2_000) })
    } catch {
      t.abort('GUARD_STATUS_UNAVAILABLE', 'monitor-expired', 'unknown')
      return denyDecision('BATCH_GUARD_STOPPED: GUARD_STATUS_UNAVAILABLE')
    }
    if (!st || st.stopped) {
      t.abort(st?.stopReason ?? 'GUARD_MISSING', st?.stopCategory ?? 'source-unknown', st?.actorKind ?? 'unknown')
      return denyDecision('BATCH_GUARD_STOPPED: ' + (st?.stopReason ?? 'GUARD_MISSING'))
    }
    if (String(st.windowId) !== t.windowId) {
      t.abort('GUARD_BINDING_MISMATCH', 'window-changed', 'unknown')
      return denyDecision('BATCH_GUARD_STOPPED: GUARD_BINDING_MISMATCH')
    }
    return next()
  }))

  if (typeof ctx.on === 'function') {
    disposers.push(ctx.on('tools/result', (exec, result) => {
      const t = taskFor(exec)
      if (!t) return
      const args = exec.arguments ?? {}
      if (t.toolResults.length < 256) {
        t.toolResults.push({
          callId: String(exec.callId),
          method: args.method ?? null,
          windowId: args.params?.windowId != null ? String(args.params.windowId) : null,
          atMs: Date.now(),
          isError: Boolean(result.isError),
          errorCode: result.isError ? (result.error?.info?.code ?? extractErrorCode(result.error?.message)) : null,
          dispatched: result.isError ? (classifyToolFailure({ message: result.error?.message, code: result.error?.info?.code }).definitelyNotDispatched ? false : null)
            : (result.value && typeof result.value === 'object' ? result.value.dispatched === true : false),
          foregroundChanged: !result.isError && result.value && typeof result.value === 'object' && typeof result.value.foregroundChanged === 'boolean'
            ? result.value.foregroundChanged : null,
        })
      }
    }))
  }

  ctx.effect(() => () => {
    for (const d of disposers.splice(0)) { try { d?.() } catch {} }
    for (const t of active.values()) t.abort('plugin-disposed', 'cancelled', 'control')
    active.clear()
  }, 'fast-control.guard')
  }

  async function runTwoStep(input) {
    if (!enabled) {
      return { ...refusal('FAST_GUARD_DISABLED', 'not-executed', { provenance }), summaryZh: '快速批内让权未启用（生产提供方硬禁用；仅隔离无桌面组件测试可显式构造入口）' }
    }
    const v = validateTaskInput(input)
    if (!v.ok) return { ...refusal(v.code, 'not-executed', { provenance }), summaryZh: v.message }
    const spec = v.value
    const agent = input.agent
    if (!agent || typeof agent !== 'object' || !agent.ctx) {
      return { ...refusal('AGENT_REQUIRED', 'not-executed', { provenance }), summaryZh: '必须传入真实原 Agent 实例，不能仅凭句柄或自报' }
    }
    const agentsSvc = typeof ctx.get === 'function' ? ctx.get('agents') : undefined
    if (agentsSvc && typeof agentsSvc.list === 'function' && !agentsSvc.list().includes(agent)) {
      return { ...refusal('AGENT_NOT_REGISTERED', 'not-executed', { provenance }), summaryZh: '目标 agent 不在宿主 agents 注册表中' }
    }
    const bridge = options.nativeBridge ?? (typeof ctx.get === 'function' ? ctx.get('cuaBatchGuard') : undefined)
    if (!bridge || !['arm', 'status', 'disarm'].every(k => typeof bridge[k] === 'function')) {
      return { ...refusal('GUARD_BRIDGE_UNAVAILABLE', 'not-executed', { provenance }), summaryZh: '缺少原生批内守卫桥接，拒绝无守卫降级执行' }
    }

    const taskAbort = new AbortController()
    const t = {
      agent, bridge, appHandle: spec.appHandle, windowId: spec.windowId, guardId: null,
      deadlineAt: Date.now() + spec.deadlineMs,
      taskAbort, cancelledByCaller: false, internalAbort: false, localStop: null,
      preExecute: [], toolResults: [],
      abort(reason, category, actorKind) {
        if (!t.localStop) t.localStop = { reason, category, actorKind: actorKind ?? null }
        if (!t.internalAbort) {
          t.internalAbort = true
          try { t.taskAbort.abort(new Error(reason)) } catch {}
        }
      },
    }
    const onExternalAbort = () => {
      if (!t.internalAbort) {
        t.cancelledByCaller = true
        t.abort('task-cancelled', 'cancelled', 'user')
      } else if (!t.localStop) {
        t.cancelledByCaller = true
      }
    }
    if (input.signal) {
      if (input.signal.aborted) onExternalAbort()
      else input.signal.addEventListener('abort', onExternalAbort, { once: true })
    }

    const makeReport = (outcomeOverride, base) => ({ ...base, outcome: outcomeOverride, outcomeLabel: OUTCOME_LABELS[outcomeOverride] })

    // 1) 预检：通过原 Agent 公开 tools.cua 走完整授权/连接管线，确认 appHandle+windowId 当前可列且可读。
    let preBatch
    try {
      preBatch = await tools.execute({
        calls: [{
          id: 'guard05-pre-' + randomUUID(),
          name: 'run_code',
          arguments: JSON.stringify({ code: buildPreflightProgram({ appHandle: spec.appHandle, windowId: spec.windowId }), description: '核对快速任务目标窗口授权与当前观察' }),
        }],
        agent,
        signal: taskAbort.signal,
      })
    } catch (err) {
      if (input.signal) input.signal.removeEventListener('abort', onExternalAbort)
      const code = extractErrorCode(err?.message ?? err)
      return { ...refusal(code, t.cancelledByCaller ? 'cancelled' : 'not-executed', { provenance }), summaryZh: '预检调用失败，未执行任何业务动作: ' + code }
    }
    const preRes = preBatch?.results?.[0]?.result
    if (!preRes || preRes.isError || t.cancelledByCaller) {
      if (input.signal) input.signal.removeEventListener('abort', onExternalAbort)
      const code = t.cancelledByCaller ? 'task-cancelled' : (preRes?.error?.info?.code ?? extractErrorCode(preRes?.error?.message ?? 'PREFLIGHT_FAILED'))
      const outcome = code === 'APP_ACCESS_REVOKED' || code === 'APP_ACCESS_REQUIRED' ? 'not-executed' : (t.cancelledByCaller ? 'cancelled' : 'not-executed')
      return { ...refusal(code, outcome, { provenance, stopCategory: code.startsWith('APP_ACCESS') ? 'revoked' : null }), summaryZh: '预检授权/窗口读取未通过，业务动作零派发: ' + code }
    }
    const pre = parseMarkerLine(preRes, PROGRAM_MARKERS.preflight)
    if (!pre || !pre.listed || !pre.stateOk) {
      if (input.signal) input.signal.removeEventListener('abort', onExternalAbort)
      const code = pre?.errorCode || 'PREFLIGHT_FAILED'
      return { ...refusal(code, 'not-executed', { provenance, stopCategory: code === 'OBSERVATION_MISMATCH' ? 'window-changed' : null }), summaryZh: '预检未确认目标窗口绑定: ' + code }
    }

    // 2) 原生守卫租约：由原生反查实时已授权连接中的 appHandle/windowId（自报布尔无效）。
    let armed
    try {
      armed = await bridge.arm({ appHandle: spec.appHandle, windowId: spec.windowId, durationMs: spec.guardDurationMs, signal: AbortSignal.timeout(5_000) })
    } catch (err) {
      if (input.signal) input.signal.removeEventListener('abort', onExternalAbort)
      const code = err?.code || extractErrorCode(err?.message ?? err)
      return { ...refusal(code, 'not-executed', { provenance, stopCategory: code === 'SESSION_LOCKED' ? 'session-locked' : null }), summaryZh: '原生守卫无法绑定授权目标，拒绝执行: ' + code }
    }
    if (!armed || armed.windowId !== spec.windowId || armed.appHandle !== spec.appHandle || !armed.active || armed.stopped) {
      if (armed?.guardId) { try { await bridge.disarm({ guardId: armed.guardId, signal: AbortSignal.timeout(5_000) }) } catch {} }
      if (input.signal) input.signal.removeEventListener('abort', onExternalAbort)
      return { ...refusal('GUARD_ARM_BINDING_MISMATCH', 'not-executed', { provenance }), summaryZh: '原生守卫租约返回绑定不一致，已撤回租约并拒绝执行' }
    }
    t.guardId = armed.guardId

    // 3) 主执行：同一次原 Agent 的 PTC 批内串行两步，宿主守卫/pre-execute/每步授权/原生 Perform 前检查同时生效。
    const outerCallId = 'guard05-main-' + randomUUID()
    active.set(outerCallId, t)
    let batch = null, outerError = null
    try {
      batch = await tools.execute({
        calls: [{
          id: outerCallId,
          name: 'run_code',
          arguments: JSON.stringify({ code: buildTwoStepProgram(spec), description: '受保护批内最短两步路径' }),
        }],
        agent,
        signal: taskAbort.signal,
      })
    } catch (err) {
      outerError = err
      if (!t.localStop) t.localStop = { reason: taskAbort.signal.aborted ? 'task-aborted' : (extractErrorCode(err?.message)), category: taskAbort.signal.aborted ? 'cancelled' : 'source-unknown', actorKind: null }
    } finally {
      active.delete(outerCallId)
      if (!taskAbort.signal.aborted) {
        // 不再派发任何业务意图；正常结束时也要停止守卫租约。
        t.internalAbort = true
      }
    }

    // 4) 收尾与证据汇总：等待管线完全静止后 disarm 原生租约并取回最终原生事件与首次停因。
    let nativeFinal = null, disarmError = null, disarmed = false
    try {
      const d = await bridge.disarm({ guardId: t.guardId, signal: AbortSignal.timeout(5_000) })
      if (d && typeof d.stopped === 'boolean') { nativeFinal = d; disarmed = true }
      else if (d && d.removed === false) { disarmed = false; disarmError = 'already-removed' }
      else disarmError = 'unexpected-disarm-reply'
    } catch (err) {
      disarmError = err?.code || String(err?.message ?? err)
    }
    if (!disarmed) {
      try { if (bridge.cancel) nativeFinal = await bridge.cancel({ guardId: t.guardId, reason: 'task-cleanup', category: 'monitor-expired', signal: AbortSignal.timeout(3_000) }) } catch {}
    }

    const mainRes = batch?.results?.[0]?.result
    const program = mainRes && !mainRes.isError ? parseMarkerLine(mainRes, PROGRAM_MARKERS.main) : null
    const steps = Array.isArray(program?.steps) ? program.steps : []
    const allAttempts = steps.flatMap(s => Array.isArray(s.attempts) ? s.attempts : [])
    const programDispatchedCount = allAttempts.filter(a => a.dispatched === true).length
    const pipelineBusiness = t.toolResults.filter(r => BUSINESS_ALLOWED_METHODS.includes(r.method))
    const businessDispatchedCount = pipelineBusiness.filter(r => !r.isError && r.dispatched === true).length
    const programUnknown = allAttempts.filter(a => a.dispatched === null || UNKNOWN_CODES.has(a.errorCode)).length
    const hostUnknown = t.toolResults.filter(r => BUSINESS_ALLOWED_METHODS.includes(r.method) && r.isError && r.dispatched !== false).length
    const unknownBusinessResults = Math.max(programUnknown, hostUnknown)

    const completedSteps = []
    for (const s of steps) {
      if (s.verified && s.lastVerifiedStepCandidate) completedSteps.push(s.step)
      else break
    }
    const lastVerifiedStep = completedSteps.length ? completedSteps[completedSteps.length - 1] : 0
    const unknownOutcomeSteps = [...new Set(steps.filter(s => (s.attempts || []).some(a => a.dispatched === null || UNKNOWN_CODES.has(a.errorCode))).map(s => s.step))]
    const notExecutedSteps = steps
      .filter(s => !(s.verified && s.lastVerifiedStepCandidate) && (s.attempts || []).every(a => a.dispatched === false))
      .map(s => s.step)

    // 停因优先级：原生守卫已锁定的首次停因 > 本服务在 pre-execute/bridge 锁定的停因 > 程序内已知结果分类。
    let stopReason = null, stopCategory = null, actorKind = null
    if (nativeFinal?.stopped) {
      stopReason = nativeFinal.stopReason
      stopCategory = nativeFinal.stopCategory
      actorKind = nativeFinal.actorKind
    } else if (t.localStop) {
      stopReason = t.localStop.reason
      stopCategory = t.localStop.category
      actorKind = t.localStop.actorKind
    }

    const outerCode = mainRes?.isError ? (mainRes.error?.info?.code ?? extractErrorCode(mainRes.error?.message)) : (outerError ? extractErrorCode(outerError.message) : null)
    // 已被重试恢复的早期失败不算终态错误；终态错误以程序汇总 stopReason 为准，外层异常仅在未完成时补充。
    const unrecoveredErr = steps.filter(s => !(s.verified && s.lastVerifiedStepCandidate)).flatMap(s => (s.attempts || []).filter(a => a.errorCode)).at(-1)?.errorCode
    const errCode = (program?.stopReason && program.stopReason !== 'condition-timeout' ? program.stopReason : null)
      || (!program ? outerCode : (completedSteps.length < 2 ? (unrecoveredErr || outerCode) : null));

    if (!stopReason) {
      if (program?.stopReason === 'condition-timeout') { stopReason = 'condition-timeout'; stopCategory = 'condition-timeout' }
      else if (t.cancelledByCaller || errCode === 'task-cancelled') { stopReason = 'task-cancelled'; stopCategory = 'cancelled'; actorKind = 'user' }
      else if (errCode && BUSY_SET.has(errCode)) { stopReason = 'input-busy'; stopCategory = 'busy'; actorKind = 'system-busy' }
      else if (errCode === 'APP_ACCESS_REVOKED' || errCode === 'APP_ACCESS_REQUIRED') { stopReason = errCode; stopCategory = 'revoked'; actorKind = 'user-permission' }
      else if (errCode === 'SESSION_LOCKED') { stopReason = errCode; stopCategory = 'session-locked'; actorKind = 'system' }
      else if (errCode && ['NATIVE_CLOSED', 'NATIVE_EOF', 'NATIVE_EXITED', 'NATIVE_IO', 'STALE_APP'].includes(errCode)) { stopReason = errCode; stopCategory = 'disconnected'; actorKind = 'system' }
      else if (errCode === 'ELEMENT_NOT_IN_FRESH_OBSERVATION') { stopReason = errCode; stopCategory = 'observation-stale'; actorKind = 'unknown' }
      else if (errCode === 'foreground-changed') { stopReason = 'foreground-changed'; stopCategory = 'foreground-changed'; actorKind = 'unknown' }
      else if (errCode === 'foreground-unknown') { stopReason = 'foreground-unknown'; stopCategory = 'foreground-unknown'; actorKind = 'unknown' }
      else if (errCode === 'VERIFICATION_PREEXISTING' || errCode === 'VERIFICATION_REQUIRED') { stopReason = errCode; stopCategory = 'verification'; actorKind = 'unknown' }
      else if (errCode === 'verification-failed') { stopReason = 'verification-failed'; stopCategory = 'verification'; actorKind = 'unknown' }
      else if (errCode && (taskAbort.signal.aborted || ['ABORTED', 'ABORTED_BEFORE_DISPATCH', 'BATCH_GUARD_STOPPED'].includes(errCode))) { stopReason = 'task-aborted'; stopCategory = 'cancelled' }
      else if (completedSteps.length < 2 && outerError) { stopReason = errCode || 'OUTER_PROGRAM_FAILED'; stopCategory = 'source-unknown' }
    }

    const guardHookCoverageOk = program !== null ? t.toolResults.length > 0 : (t.toolResults.length > 0 || allAttempts.length === 0)
    const fgChangedSeen = allAttempts.some(a => a.foregroundChanged === true)
      || t.toolResults.some(r => r.foregroundChanged === true)
    const postStopIntentDispatches = (() => {
      const stopEv = (nativeFinal?.events ?? []).find(e => e.kind === 'stop')
      if (!stopEv) return 0
      return allAttempts.filter(a => a.dispatched === true && Number.isFinite(a.intentAt) && a.intentAt >= stopEv.atMs).length
    })()

    const summaryInput = {
      stopReason, stopCategory, busyRefused: stopReason === 'input-busy', cancelledByCaller: t.cancelledByCaller,
      inFlightBusinessAtStop: false, unknownBusinessResults, businessDispatchedCount,
      completedCount: completedSteps.length,
    }
    let outcome = steps.length === 0 && businessDispatchedCount === 0 && !program
      ? (stopCategory === 'cancelled' ? 'cancelled' : 'not-executed')
      : resolveTerminalState(summaryInput).outcome
    if (completedSteps.length === 2 && !stopReason && businessDispatchedCount === 2 && programDispatchedCount === 2 && guardHookCoverageOk) {
      outcome = 'verified-completed'
    } else if (outcome === 'verified-completed') {
      outcome = unknownBusinessResults > 0 ? 'dispatched-unknown' : 'needs-confirmation'
    }
    if (!guardHookCoverageOk || postStopIntentDispatches > 0) {
      if (outcome === 'verified-completed') outcome = 'needs-confirmation'
    }
    if (!stopReason && outcome !== 'verified-completed') stopReason = completedSteps.length > 0 ? 'incomplete-unverified' : 'no-verified-step'

    // 必要释放单列清理：不借清理发任何业务动作；宿主提供 releaseInputs 时才调用，且如实记录结果。
    const cleanup = []
    if ((stopCategory || outcome !== 'verified-completed') && typeof ctx.get === 'function') {
      const cuaPrograms = ctx.get('cuaPrograms')
      if (cuaPrograms && typeof cuaPrograms.releaseInputs === 'function') {
        try {
          await cuaPrograms.releaseInputs(agent)
          cleanup.push({ kind: 'releaseInputs', attempted: true, ok: true, businessContinuation: false })
        } catch (err) {
          cleanup.push({ kind: 'releaseInputs', attempted: true, ok: false, businessContinuation: false, errorCode: extractErrorCode(err?.message) })
        }
      } else {
        cleanup.push({ kind: 'releaseInputs', attempted: false, ok: null, businessContinuation: false, reason: '宿主未暴露 cuaPrograms.releaseInputs；原生连接断开/取消路径自管必要释放' })
      }
    }

    if (input.signal) input.signal.removeEventListener('abort', onExternalAbort)

    return {
      taskId: spec.taskId,
      outcome,
      outcomeLabel: OUTCOME_LABELS[outcome],
      stopReason,
      stopCategory,
      actorKind,
      lastVerifiedStep,
      completedSteps,
      notExecutedSteps,
      unknownOutcomeSteps,
      businessDispatchedCount,
      programDispatchedCount,
      hostBusinessToolCalls: pipelineBusiness.length,
      unknownBusinessResults,
      postStopIntentDispatches,
      replayCount: 0,
      busyRefused: stopReason === 'input-busy',
      guardDisarmed: disarmed,
      disarmError,
      guardHookCoverageOk,
      steps,
      wait: program?.wait ?? null,
      treeReads: Array.isArray(program?.treeReads) ? program.treeReads : [],
      pipelineToolResults: t.toolResults,
      nativeGuard: nativeFinal ? {
        guardId: nativeFinal.guardId, windowId: nativeFinal.windowId, appHandle: nativeFinal.appHandle,
        stopped: nativeFinal.stopped, stopReason: nativeFinal.stopReason, stopCategory: nativeFinal.stopCategory, actorKind: nativeFinal.actorKind,
      } : null,
      nativeGuardEvents: nativeFinal?.events ?? [],
      foreground: {
        baselineForegroundRoot: armed.baselineForegroundRoot ?? null,
        foregroundChangedSeen: fgChangedSeen,
        actionRepliesWithUnknownForeground: allAttempts.filter(a => a.dispatched === true && a.foregroundChanged === null).length,
        verificationNote: '原生 BatchGuard 在每次业务 Perform 前核对前台根窗口等于基线；动作回执 foregroundChanged 单列，不拿 null 冒充未变化',
      },
      cleanup,
      recovery: { autoResume: false, conditionsZh: [...RECOVERY_BASE_ZH] },
      provenance,
      summaryZh: '终态：' + (OUTCOME_LABELS[outcome] ?? outcome) + '；停因：' + String(stopReason) + '；已完成核实步骤：' + lastVerifiedStep + '；业务派发计数：' + businessDispatchedCount + '；原生守卫事件 ' + (nativeFinal?.events?.length ?? 0) + ' 条；原生租约已解除：' + (disarmed ? '是' : '否'),
    }
  }

  const service = Object.freeze({
    runTwoStep,
    get enabled() { return enabled },
    activeTaskCount() { return active.size },
  })
  if (options.provideService !== false && typeof ctx.provide === 'function') ctx.provide('cuaFastGuard', service)
  return service
}