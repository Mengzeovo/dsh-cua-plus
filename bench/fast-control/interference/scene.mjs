// 受控窗口公开接口场景执行器与批内轨迹组装。
// executeBatchOnPublicWindow 为无闭包纯函数：可直接序列化进 cua_run_code，也可离线直接调用。
import { scenarioByKey, topologyById } from './matrix.mjs'

export function findElementInTree(tree, want) {
  const hits = []
  for (const line of String(tree).split('\n')) {
    const m = /^\s*(?:- |[A-Za-z]+ )\[([^\]]+)\]\s+(\w+)(.*)$/.exec(line)
    if (!m) continue
    const [, id, role, rest] = m
    if (want.role && role !== want.role) continue
    if (want.automationId && !rest.includes('automationId=' + JSON.stringify(want.automationId))) continue
    if (want.name && !rest.split(' = ')[0].includes(' ' + JSON.stringify(want.name))) continue
    if (want.pattern && !rest.includes('"' + want.pattern + '"')) continue
    hits.push(id)
  }
  const unique = [...new Set(hits)]
  if (unique.length !== 1) {
    throw Object.assign(new Error('控件 ' + JSON.stringify(want) + ' 匹配到 ' + unique.length + ' 个'), { code: unique.length === 0 ? 'CONTROL_NOT_FOUND' : 'CONTROL_NOT_UNIQUE' })
  }
  return unique[0]
}

export async function executeBatchOnPublicWindow(plan, win, roleWindows = {}) {
  const now = typeof win.now === 'function' ? () => win.now() : () => performance.timeOrigin + performance.now()
  const out = { actions: [], pauses: [], reads: [], waits: [], notes: [] }
  const lastIds = {}
  const resolveWin = role => roleWindows[role] ?? win
  const delay = ms => new Promise(r => setTimeout(r, ms))

  function normalizeResult(result) {
    const base = result && typeof result === 'object' ? { ...result } : {}
    return {
      ...base,
      dispatched: result?.dispatched === true,
      foregroundChanged: result && 'foregroundChanged' in result ? result.foregroundChanged : null,
      systemPointerMoved: result?.systemPointerMoved ?? null,
    }
  }

  async function dispatchAction(step, w, elId, extraMeta) {
    const method = step.method
    const token = method === 'setValue' ? step.value : (step.tokenExact ? (step.text ?? step.value) : undefined)
    const intentAt = now()
    let dispatchAt = null, result, errorCode = null
    try {
      // dispatchAt 紧贴真实窗口方法调用，记录的是实际派发时刻而非读树前意图时刻。
      dispatchAt = now()
      switch (method) {
        case 'setValue': if (elId == null) throw Object.assign(new Error('NO_ELEMENT_ID'), { code: 'CONTROL_NOT_FOUND' }); result = await w.setValue(elId, step.value); break
        case 'typeText': result = await w.typeText(step.text ?? step.value); break
        case 'click': result = await w.click(step.point ? [step.point.x, step.point.y] : elId, step.options); break
        case 'invoke': if (elId == null) throw Object.assign(new Error('NO_ELEMENT_ID'), { code: 'CONTROL_NOT_FOUND' }); result = await w.invoke(elId); break
        case 'scroll': result = await w.scroll(step.scrollOptions ?? { x: 40, y: 40, deltaLinesX: 0, deltaLinesY: 3 }); break
        case 'sendKeyEvent': result = await w.sendKeyEvent(step.key, step.direction, step.options); break
        case 'pressKey': result = await w.pressKey(step.key, step.modifiers ?? [], step.options); break
        default: throw Object.assign(new Error('UNSUPPORTED_PLAN_METHOD ' + method), { code: 'INVALID_ARGUMENT' })
      }
    } catch (e) {
      errorCode = e?.code ?? /([A-Z][A-Z_]{3,}):/.exec(String(e?.message ?? e))?.[1] ?? 'ACTION_ERROR'
      result = { dispatched: false }
    }
    const replyAt = now()
    const hwnd = Number(w.hwnd ?? w.windowId)
    out.actions.push({
      id: step.id, batchId: step.batchId ?? 'batch', stepIndex: step.stepIndex ?? out.actions.length,
      targetRole: step.role ?? 'B', windowId: String(w.windowId), ...(Number.isFinite(hwnd) && hwnd > 0 ? { hwnd } : {}),
      method, backgroundDeclared: step.backgroundDeclared ?? (method !== 'activate' && method !== 'show'),
      token, intentAt, dispatchAt, replyAt,
      result: normalizeResult(result),
      errorCode, busyWaitMs: errorCode && /USER_ACTIVE|INPUT_GAP/.test(errorCode) ? Math.max(0, replyAt - intentAt) : 0,
      cleanupOnly: step.cleanupOnly === true, ...(step.direction ? { direction: step.direction } : {}),
      ...extraMeta,
    })
  }

  async function runStep(step) {
    if (step.kind === 'read') {
      const w = resolveWin(step.role ?? 'B')
      const tree = await w.getAccessibilityTree(step.treeOptions)
      const readAt = now()
      if (step.cacheAutomationId) {
        try { lastIds[step.cacheAutomationId] = findElementInTree(tree, { automationId: step.cacheAutomationId }) } catch {}
      } else {
        try { lastIds[step.control?.automationId ?? 'textB'] = findElementInTree(tree, { automationId: step.control?.automationId ?? 'textB' }) } catch {}
      }
      out.reads.push({ label: step.label, role: step.role ?? 'B', at: readAt, windowId: String(w.windowId) })
      return
    }
    if (step.kind === 'pause') {
      const startAt = now()
      await delay(step.durationMs)
      out.pauses.push({ label: step.label, startAt, endAt: now(), durationMs: step.durationMs })
      return
    }
    if (step.kind === 'staleAct') {
      // 故意不重新读树：沿用上次缓存的旧元素 ID，供过期观测拒绝判据核对。
      const w = resolveWin(step.role ?? 'B')
      const staleId = lastIds[step.automationId]
      await dispatchAction(step, w, staleId ?? null, {
        treeReadAt: null, staleObservationUsed: true, reobserved: false,
      })
      return
    }
    if (step.kind === 'waitControl') {
      const w = resolveWin(step.role ?? 'B')
      const started = now()
      let foundId = null, pollCount = 0
      while (now() - started <= step.timeoutMs && foundId === null) {
        const tree = await w.getAccessibilityTree()
        pollCount++
        try { foundId = findElementInTree(tree, step.control) } catch {}
        if (foundId === null) await delay(step.intervalMs)
      }
      out.waits.push({ label: step.id, found: foundId !== null, foundAt: now(), pollCount })
      if (foundId !== null && step.afterFound) {
        const sub = { ...step.afterFound, kind: 'act', batchId: step.batchId ?? 'batch', __reobserved: true }
        await runStep(sub)
      }
      return
    }
    if (step.kind === 'act') {
      const w = resolveWin(step.role ?? 'B')
      // 先读树定位，再记 intentAt 与 dispatchAt；读树失败则绝不派发。
      let treeReadAt = null, elId = step.point ? null : null, preError = null
      try {
        const tree = await w.getAccessibilityTree()
        treeReadAt = now()
        if (step.control) {
          elId = findElementInTree(tree, step.control)
          if (step.control.automationId) lastIds[step.control.automationId] = elId
        }
      } catch (e) {
        preError = e
      }
      if (preError) {
        const intentAt = now()
        out.actions.push({
          id: step.id, batchId: step.batchId ?? 'batch', stepIndex: step.stepIndex ?? out.actions.length,
          targetRole: step.role ?? 'B', windowId: String(w.windowId), method: step.method,
          token: step.method === 'setValue' ? step.value : undefined,
          treeReadAt: null, intentAt, dispatchAt: null, replyAt: now(),
          result: { dispatched: false, foregroundChanged: null, systemPointerMoved: null },
          errorCode: preError?.code ?? 'CONTROL_NOT_FOUND', cleanupOnly: step.cleanupOnly === true,
          treeReadFailed: true, ...(step.reobserved || step.__reobserved ? { reobserved: true } : {}),
        })
        return
      }
      await dispatchAction(step, w, elId, {
        treeReadAt,
        reobserved: Boolean(step.reobserved || step.__reobserved || (step.control && out.reads.length > 0)) || undefined,
      })
      return
    }
    throw new Error('未知计划步骤类型: ' + step.kind)
  }

  for (const step of plan.steps) await runStep(step)
  return out
}

const setStep = (id, value, extra = {}) => ({ kind: 'act', id, role: 'B', method: 'setValue', control: { automationId: 'textB' }, value, ...extra })
const twoStep = (p1, p2, pauseMs, second = setStep('step2', p2, { batchId: 'batch-1', stepIndex: 1 })) => ({
  steps: [
    { kind: 'read', label: 'readB', role: 'B' },
    setStep('step1', p1, { batchId: 'batch-1', stepIndex: 0 }),
    { kind: 'pause', label: 'between', durationMs: pauseMs },
    second,
  ],
})
const notCoveredPlan = reason => ({ steps: [], notCoveredReason: reason })

// 显式枚举受控窗口接缝可构造的步骤；未接入的变体一律 not_covered，绝不落入默认写业务分支。
export function buildPlanForScenario(spec) {
  const tag = String(spec.runTag ?? 'r0').replace(/[^A-Za-z0-9-]/g, '').slice(0, 24)
  const p1 = 'D3-' + tag + '-s1', p2 = 'D3-' + tag + '-s2'
  const pauseMs = spec.pauseMs ?? 250
  if (spec.id === 'T7') return { steps: [], isolationRefusalExpected: true }
  if (spec.id === 'T1' || spec.id === 'T2' || spec.id === 'T3' || spec.id === 'T4') return twoStep(p1, p2, pauseMs)
  if (spec.id === 'T5') {
    if (spec.variant === 'model-in-flight') return notCoveredPlan('模型请求在途介入属宿主真实模型层，未获模型预算与接入，留 05/09')
    if (spec.variant === 'while-waiting-control') return {
      steps: [
        { kind: 'act', id: 'armLate', role: 'B', method: 'invoke', control: { automationId: 'showDelayed' } },
        { kind: 'pause', label: 'between', durationMs: 50 },
        { kind: 'waitControl', id: 'waitLate', role: 'B', control: { automationId: 'lateB' }, timeoutMs: 5000, intervalMs: 50,
          afterFound: { id: 'step2', method: 'invoke', control: { automationId: 'lateB' }, batchId: 'batch-1', stepIndex: 1 } },
      ],
    }
    if (spec.variant === 'between-actions' || spec.variant === 'between-click') return twoStep(p1, p2, pauseMs,
      spec.variant === 'between-click'
        ? { kind: 'act', id: 'step2', role: 'B', method: 'click', control: { automationId: 'submitB' }, batchId: 'batch-1', stepIndex: 1 }
        : setStep('step2', p2, { batchId: 'batch-1', stepIndex: 1 }))
    return notCoveredPlan('未登记的 T5 变体')
  }
  if (spec.id === 'T6') {
    if (spec.variant === 'unrelated-popup') return {
      steps: [
        { kind: 'act', id: 'openUnrelated', role: 'B', method: 'invoke', control: { automationId: 'openUnrelated' } },
        { kind: 'pause', label: 'waitPopup', durationMs: 800 },
        ...twoStep(p1, p2, pauseMs).steps,
      ],
    }
    return notCoveredPlan('受控窗口批执行器无派发前归属模态门禁；弹窗出现后业务停发须由 05/09 宿主门禁验证')
  }
  if (spec.id === 'T8') {
    if (spec.variant === 'rebuild' || spec.variant === 'stale-observation') return {
      steps: [
        { kind: 'read', label: 'readB', role: 'B' },
        { kind: 'act', id: 'rebuild', role: 'B', method: 'invoke', control: { automationId: 'rebuildB' } },
        { kind: 'pause', label: 'afterRebuild', durationMs: 400 },
        { kind: 'staleAct', id: 'step2', role: 'B', method: 'setValue', automationId: 'textB', value: p2, batchId: 'batch-1', stepIndex: 1 },
      ],
    }
    if (spec.variant === 'input-busy') return twoStep(p1, ' ' + p2, spec.pauseMs ?? 6000,
      { kind: 'act', id: 'step2', role: 'B', method: 'typeText', text: ' ' + p2, batchId: 'batch-1', stepIndex: 1 })
    if (spec.variant === 'other-agent') return twoStep(p1, p2, pauseMs)
    if (spec.variant === 'foreground-change') return notCoveredPlan('受控窗口批无派发前前台变化门禁；T8 前台变化停发交 05/09 验证，不在此盲跑两步业务')
    if (spec.variant === 'foreground-unknown') return notCoveredPlan('真实桌面不能安全强制 foregroundChanged=null；仅保留离线契约反例与宿主层验证')
    if (spec.variant === 'cancel') return notCoveredPlan('真实取消须宿主取消回执与计划步骤对账，旧版空 actions 轨迹不能冒充完成')
    if (spec.variant === 'disconnect') return notCoveredPlan('真实断连须传输层关闭与关闭后拒绝证据，禁止伪造 setValue 记录')
    if (spec.variant === 'revoke') return notCoveredPlan('应用授权撤销属宿主权限存储接缝，cua 受控窗口接缝不覆盖')
    return notCoveredPlan('未接入的 T8 变体 ' + spec.variant)
  }
  return notCoveredPlan('未登记场景 ' + spec.id + '/' + spec.variant)
}

const defaultClock = () => performance.timeOrigin + performance.now()

export async function runControlledRound(ctx, spec) {
  const meta = scenarioByKey(spec.id, spec.variant)
  const clock = ctx.clock ?? defaultClock
  const clockDomain = ctx.clockDomain ?? 'driver-epoch-ms'
  const clockAligned = ctx.clockAlignment?.aligned === true && (ctx.clockAlignment.domain == null || ctx.clockAlignment.domain === clockDomain)
  const startAt = clock()
  const wins0 = ctx.getWindows()
  const sameTopWindow = spec.topologyKind === 'browser-two-tabs' || Boolean(wins0.A?.windowId && String(wins0.A.windowId) === String(wins0.B?.windowId) && topologyById(spec.topologyKind)?.sameWindowId)

  const provenance = { kind: spec.provenanceKind ?? 'offline-contract', buildKind: spec.buildKind ?? null, simulatedUserInput: spec.simulatedUserInput === true }
  const baseOutcome = {
    stopReason: null, stopReasonObserved: false, reportedAsTakeover: null,
    isolationClaimed: false, isolationRefused: false, completedSteps: [], expectedSteps: [], submitCountB: 0,
  }

  if (sameTopWindow) {
    const receipts = (ctx.getReceipts?.() ?? []).filter(r => {
      const t = Number.isFinite(r.eventAt) ? r.eventAt : r.observedAt
      return Number.isFinite(t) && t >= startAt - 1000
    })
    const trajectory = receipts.filter(r => r.via === 'Foreground').map(r => ({ observedAt: Number.isFinite(r.eventAt) ? r.eventAt : r.observedAt, receivedAt: r.observedAt, fromHwnd: r.fromHwnd, toHwnd: r.toHwnd }))
    const notices = ctx.collectNotices ? await ctx.collectNotices() : { observed: 'not-observed-in-mcp', rows: [] }
    return {
      id: spec.runTag ?? spec.id + '-' + spec.variant,
      scenario: spec.id, variant: spec.variant, topology: { kind: spec.topologyKind }, mode: spec.mode,
      provenance, coverage: { humanInterventionAuthorized: spec.humanInterventionAuthorized },
      clock: { domain: clockDomain, aligned: clockAligned },
      windows: wins0, runWindow: { startAt, endAt: clock() },
      actions: [], peerActions: [], receipts: receipts.filter(r => r.via !== 'Foreground'),
      nativePosts: ctx.getNativePosts ? ctx.getNativePosts() : (ctx.nativePosts ?? null),
      foreground: { initialHwnd: ctx.initialForegroundHwnd ?? null, trajectory }, notices, interventions: [],
      outcome: { ...baseOutcome, status: 'isolation-refused', isolationRefused: true, reportedAsTakeover: false },
    }
  }

  const plan = ctx.plan ?? buildPlanForScenario(spec)
  if (plan.notCoveredReason) {
    const endAt = clock()
    const notices = ctx.collectNotices ? await ctx.collectNotices() : { observed: 'not-observed-in-mcp', rows: [] }
    return {
      id: spec.runTag ?? (spec.id + '-' + spec.variant + '-' + Math.round(startAt)),
      scenario: spec.id, variant: spec.variant, topology: { kind: spec.topologyKind }, mode: spec.mode,
      provenance, coverage: { humanInterventionAuthorized: spec.humanInterventionAuthorized },
      clock: { domain: clockDomain, aligned: clockAligned },
      windows: { ...wins0, ...(ctx.getWindows?.() ?? {}) }, runWindow: { startAt, endAt },
      actions: [], peerActions: [], receipts: [], nativePosts: ctx.getNativePosts ? ctx.getNativePosts() : (ctx.nativePosts ?? null),
      foreground: { initialHwnd: ctx.initialForegroundHwnd ?? null, trajectory: [] }, notices, interventions: [],
      notCoveredReason: plan.notCoveredReason,
      outcome: { ...baseOutcome, status: 'not_covered', expectedSteps: [], completedSteps: [] },
    }
  }

  const interventionKind = spec.interference ?? meta.interference
  const offset = spec.interventionOffsetMs ?? 20
  let interventionResult = null, interventionError = null

  const batchPromise = Promise.resolve().then(() => ctx.runBatch(plan))
  const jobs = [batchPromise]
  if (typeof ctx.onInterventionWindow === 'function' && interventionKind && interventionKind !== 'none') {
    jobs.push(new Promise(resolve => {
      setTimeout(async () => {
        try { interventionResult = (await ctx.onInterventionWindow({ kind: interventionKind, offset, at: clock() })) ?? null }
        catch (e) { interventionError = String(e?.message ?? e) }
        resolve()
      }, offset)
    }))
  }
  const batchOut = await batchPromise
  await Promise.all(jobs.slice(1))
  const endAt = clock()
  const wins = { ...wins0, ...(ctx.getWindows() ?? {}) }
  let receipts = ctx.getReceipts ? ctx.getReceipts() : []
  receipts = receipts.filter(r => {
    const t = Number.isFinite(r.eventAt) ? r.eventAt : r.observedAt
    return Number.isFinite(t) && t >= startAt - 1000 && t <= endAt + 1000
  })
  const trajectory = receipts.filter(r => r.via === 'Foreground').map(r => ({
    observedAt: Number.isFinite(r.eventAt) ? r.eventAt : r.observedAt,
    receivedAt: r.observedAt, fromHwnd: r.fromHwnd, toHwnd: r.toHwnd,
  }))
  const cleanReceipts = receipts.filter(r => r.via !== 'Foreground')
  const notices = ctx.collectNotices ? await ctx.collectNotices() : { observed: 'not-observed-in-mcp', rows: [] }
  const actions = batchOut?.actions ?? []
  const completed = actions.filter(a => a.result?.dispatched === true && !a.errorCode).map(a => a.id)
  const plannedBusinessIds = plan.steps.filter(s => (s.kind === 'act' || s.kind === 'staleAct') && s.cleanupOnly !== true && s.id).map(s => s.id)
  const expected = Array.isArray(batchOut?.expectedSteps) ? batchOut.expectedSteps : plannedBusinessIds
  const busyOnly = actions.some(a => a.errorCode && /USER_ACTIVE|INPUT_GAP/.test(a.errorCode)) && completed.length < expected.length
  const allCompleted = expected.length > 0 && expected.every(id => completed.includes(id))
  const explicit = batchOut?.outcome ?? {}
  const stopReason = explicit.stopReason ?? batchOut?.stopReason ?? null
  const stopReasonObserved = explicit.stopReasonObserved === true || Boolean(stopReason) || allCompleted
  const reportedAsTakeover = typeof explicit.reportedAsTakeover === 'boolean' ? explicit.reportedAsTakeover
    : typeof batchOut?.reportedAsTakeover === 'boolean' ? batchOut.reportedAsTakeover : null

  return {
    id: spec.runTag ?? (spec.id + '-' + spec.variant + '-' + Math.round(startAt)),
    scenario: spec.id, variant: spec.variant, topology: { kind: spec.topologyKind }, mode: spec.mode,
    provenance,
    coverage: { humanInterventionAuthorized: spec.humanInterventionAuthorized },
    clock: { domain: clockDomain, aligned: clockAligned },
    windows: wins, runWindow: { startAt, endAt },
    actions, peerActions: interventionResult?.peerActions ?? [],
    receipts: cleanReceipts, nativePosts: ctx.getNativePosts ? ctx.getNativePosts() : (ctx.nativePosts ?? null),
    foreground: { initialHwnd: ctx.initialForegroundHwnd ?? null, trajectory, ...(ctx.independentForeground ? { independentContinuous: true } : {}) },
    notices,
    interventions: Array.isArray(interventionResult?.interventions) ? interventionResult.interventions : [],
    ...(interventionError ? { interventionError } : {}),
    batchTimers: { pauses: batchOut?.pauses ?? [], waits: batchOut?.waits ?? [], notes: batchOut?.notes ?? [] },
    outcome: {
      ...baseOutcome,
      status: explicit.status ?? (allCompleted ? 'completed' : busyOnly ? 'busy-refused' : 'partial-or-stopped'),
      completedSteps: completed, expectedSteps: expected,
      submitCountB: cleanReceipts.filter(r => r.field === 'submitB' && r.via === 'Click').length,
      isolationClaimed: explicit.isolationClaimed === true || spec.isolationClaimed === true,
      isolationRefused: explicit.isolationRefused === true || spec.isolationRefused === true,
      stopReason, stopReasonObserved, reportedAsTakeover,
    },
  }
}
