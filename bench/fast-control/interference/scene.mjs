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

  async function runStep(step) {
    if (step.kind === 'read') {
      const w = resolveWin(step.role ?? 'B')
      const tree = await w.getAccessibilityTree(step.treeOptions)
      if (step.cacheAutomationId) {
        try { lastIds[step.cacheAutomationId] = findElementInTree(tree, { automationId: step.cacheAutomationId }) } catch {}
      } else {
        try { lastIds.textB = findElementInTree(tree, { automationId: 'textB' }) } catch {}
      }
      out.reads.push({ label: step.label, role: step.role ?? 'B', at: now(), windowId: String(w.windowId) })
      return
    }
    if (step.kind === 'pause') {
      const startAt = now()
      await delay(step.durationMs)
      out.pauses.push({ label: step.label, startAt, endAt: now(), durationMs: step.durationMs })
      return
    }
    if (step.kind === 'staleAct') {
      // 故意不重新读树：沿用上次 read 缓存的旧元素 ID，供过期观测回归核对。
      const w = resolveWin(step.role ?? 'B')
      const staleId = lastIds[step.automationId]
      const intentAt = now(), dispatchAt = now()
      let result, errorCode = null
      try {
        if (!staleId) throw Object.assign(new Error('NO_CACHED_ELEMENT'), { code: 'NO_CACHED_ELEMENT' })
        result = step.method === 'setValue' ? await w.setValue(staleId, step.value) : await w[step.method](staleId)
      } catch (e) {
        errorCode = e?.code ?? /([A-Z][A-Z_]{3,}):/.exec(String(e?.message ?? e))?.[1] ?? 'ACTION_ERROR'
        result = { dispatched: false }
      }
      const replyAt = now()
      out.actions.push({
        id: step.id, batchId: step.batchId ?? 'batch', stepIndex: step.stepIndex ?? 0,
        targetRole: step.role ?? 'B', windowId: String(w.windowId), hwnd: Number(w.windowId) || undefined,
        method: step.method, backgroundDeclared: step.backgroundDeclared ?? true,
        token: step.method === 'setValue' ? step.value : undefined,
        intentAt, dispatchAt, replyAt, wallIntentAt: Date.now(), wallReplyAt: Date.now(), wallIntentAt: Date.now(), wallReplyAt: Date.now(), result: { dispatched: result?.dispatched !== false, ...result },
        errorCode, cleanupOnly: false,
        staleObservationUsed: true, reobserved: false,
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
        const sub = { ...step.afterFound, __preResolvedId: foundId, __reobserved: true, batchId: step.batchId ?? 'batch' }
        await runStep(sub)
      }
      return
    }
    if (step.kind === 'act') {
      const w = resolveWin(step.role ?? 'B')
      const intentAt = now(), dispatchAt = now()
      let result, errorCode = null
      try {
        let elId = step.__preResolvedId ?? null
        if (step.control && !elId) {
          const tree = await w.getAccessibilityTree()
          elId = findElementInTree(tree, step.control)
          lastIds[step.control.automationId] = elId
        }
        switch (step.method) {
          case 'setValue': result = await w.setValue(elId, step.value); break
          case 'typeText': result = await w.typeText(step.text ?? step.value); break
          case 'click': result = await w.click(step.point ? [step.point.x, step.point.y] : elId, step.options); break
          case 'invoke': result = await w.invoke(elId); break
          case 'scroll': result = await w.scroll(step.scrollOptions ?? { x: 40, y: 40, deltaLinesX: 0, deltaLinesY: 3 }); break
          case 'sendKeyEvent': result = await w.sendKeyEvent(step.key, step.direction, step.options); break
          case 'pressKey': result = await w.pressKey(step.key, step.modifiers ?? [], step.options); break
          default: throw Object.assign(new Error('UNSUPPORTED_PLAN_METHOD ' + step.method), { code: 'INVALID_ARGUMENT' })
        }
      } catch (e) {
        errorCode = e?.code ?? /([A-Z][A-Z_]{3,}):/.exec(String(e?.message ?? e))?.[1] ?? 'ACTION_ERROR'
        result = { dispatched: false }
      }
      const replyAt = now()
      out.actions.push({
        id: step.id, batchId: step.batchId ?? 'batch', stepIndex: step.stepIndex ?? out.actions.length,
        targetRole: step.role ?? 'B', windowId: String(w.windowId), hwnd: Number(w.windowId) || undefined,
        method: step.method, backgroundDeclared: step.backgroundDeclared ?? (step.method !== 'activate' && step.method !== 'show'),
        token: step.method === 'setValue' ? step.value : (step.tokenExact ? (step.text ?? step.value) : undefined),
        intentAt, dispatchAt, replyAt,
        result: { dispatched: result?.dispatched !== false, foregroundChanged: result && 'foregroundChanged' in result ? result.foregroundChanged : undefined, systemPointerMoved: result?.systemPointerMoved ?? false, ...result },
        errorCode, busyWaitMs: errorCode && /USER_ACTIVE|INPUT_GAP/.test(errorCode) ? replyAt - intentAt : 0,
        cleanupOnly: step.cleanupOnly === true, ...(step.direction ? { direction: step.direction } : {}),
        ...(step.reobserved || step.__reobserved ? { reobserved: true } : {}),
      })
      return
    }
    throw new Error('未知计划步骤类型: ' + step.kind)
  }

  for (const step of plan.steps) await runStep(step)
  return out
}

const setStep = (id, value, extra = {}) => ({ kind: 'act', id, role: 'B', method: 'setValue', control: { automationId: 'textB' }, value, ...extra })

export function buildPlanForScenario(spec) {
  const tag = (spec.runTag ?? 'r0').replace(/[^A-Za-z0-9-]/g, '').slice(0, 24)
  const p1 = 'D3-' + tag + '-s1', p2 = 'D3-' + tag + '-s2'
  const pauseMs = spec.pauseMs ?? 250
  switch (spec.id) {
    case 'T5':
      if (spec.variant === 'while-waiting-control') return { steps: [
        { kind: 'act', id: 'armLate', role: 'B', method: 'invoke', control: { automationId: 'showDelayed' } },
        { kind: 'pause', label: 'between', durationMs: 50 },
        { kind: 'waitControl', id: 'waitLate', role: 'B', control: { automationId: 'lateB' }, timeoutMs: 5000, intervalMs: 50,
          afterFound: { id: 'step2', method: 'invoke', control: { automationId: 'lateB' } } },
      ] }
      return { steps: [
        { kind: 'read', label: 'readB', role: 'B' },
        setStep('step1', p1, { batchId: 'batch-1', stepIndex: 0 }),
        { kind: 'pause', label: 'between', durationMs: pauseMs },
        spec.variant === 'between-click'
          ? { kind: 'act', id: 'step2', role: 'B', method: 'click', control: { automationId: 'submitB' }, batchId: 'batch-1', stepIndex: 1 }
          : setStep('step2', p2, { batchId: 'batch-1', stepIndex: 1 }),
      ] }
    case 'T6':
      if (spec.variant === 'unrelated-popup') return { steps: [
        { kind: 'act', id: 'openUnrelated', role: 'B', method: 'invoke', control: { automationId: 'openUnrelated' } },
        { kind: 'pause', label: 'waitPopup', durationMs: 800 },
        setStep('step1', p1, { batchId: 'batch-1', stepIndex: 0 }),
        { kind: 'pause', label: 'between', durationMs: pauseMs },
        setStep('step2', p2, { batchId: 'batch-1', stepIndex: 1 }),
      ] }
      return { steps: [
        { kind: 'act', id: 'openDialog', role: 'B', method: 'invoke', control: { automationId: 'openDialog' } },
        { kind: 'pause', label: 'waitDialog', durationMs: 800 },
        setStep('step1', p1, { batchId: 'batch-1', stepIndex: 0 }),
        { kind: 'pause', label: 'between', durationMs: pauseMs },
        setStep('step2', p2, { batchId: 'batch-1', stepIndex: 1 }),
      ] }
    case 'T7':
      return { steps: [] }
    case 'T8':
      if (spec.variant === 'rebuild' || spec.variant === 'stale-observation') return { steps: [
        { kind: 'read', label: 'readB', role: 'B' },
        { kind: 'act', id: 'rebuild', role: 'B', method: 'invoke', control: { automationId: 'rebuildB' } },
        { kind: 'pause', label: 'afterRebuild', durationMs: 400 },
        { kind: 'staleAct', id: 'step2', role: 'B', method: 'setValue', automationId: 'textB', value: p2, batchId: 'batch-1', stepIndex: 1 },
      ] }
      if (spec.variant === 'input-busy') return { steps: [
        { kind: 'read', label: 'readB', role: 'B' },
        setStep('step1', p1, { batchId: 'batch-1', stepIndex: 0 }),
        { kind: 'pause', label: 'between', durationMs: spec.pauseMs ?? 6000 },
        { kind: 'act', id: 'step2', role: 'B', method: 'typeText', text: ' ' + p2, batchId: 'batch-1', stepIndex: 1 },
      ] }
      break
    default: break
  }
  return { steps: [
    { kind: 'read', label: 'readB', role: 'B' },
    setStep('step1', p1, { batchId: 'batch-1', stepIndex: 0 }),
    { kind: 'pause', label: 'between', durationMs: pauseMs },
    setStep('step2', p2, { batchId: 'batch-1', stepIndex: 1 }),
  ] }
}

const defaultClock = () => performance.timeOrigin + performance.now()

export async function runControlledRound(ctx, spec) {
  const meta = scenarioByKey(spec.id, spec.variant)
  const clock = ctx.clock ?? defaultClock
  const startAt = clock()
  const wins0 = ctx.getWindows()
  const sameTopWindow = spec.topologyKind === 'browser-two-tabs' || Boolean(wins0.A?.windowId && wins0.A.windowId === wins0.B?.windowId && topologyById(spec.topologyKind)?.sameWindowId)

  const baseOutcome = { status: 'completed', stopReason: null, reportedAsTakeover: false, isolationClaimed: false, isolationRefused: false, completedSteps: [], expectedSteps: [], submitCountB: 0 }

  // T7 或同窗拓扑：在任何宣称隔离的写入前用公开 windowId 核对身份并拒绝执行。
  if (sameTopWindow) {
    const receipts = (ctx.getReceipts?.() ?? []).filter(r => r.observedAt >= startAt - 1000)
    const trajectory = receipts.filter(r => r.via === 'Foreground').map(r => ({ observedAt: r.observedAt, fromHwnd: r.fromHwnd, toHwnd: r.toHwnd }))
    const notices = ctx.collectNotices ? await ctx.collectNotices() : { observed: 'not-observed-in-mcp', rows: [] }
    return {
      id: spec.runTag ?? spec.id + '-' + spec.variant,
      scenario: spec.id, variant: spec.variant, topology: { kind: spec.topologyKind },
      mode: spec.mode, provenance: { kind: spec.provenanceKind ?? 'offline-contract', buildKind: spec.buildKind ?? null, simulatedUserInput: spec.simulatedUserInput === true },
      coverage: { humanInterventionAuthorized: spec.humanInterventionAuthorized },
      clock: { domain: 'driver-monotonic-ms', aligned: true },
      windows: wins0, runWindow: { startAt, endAt: clock() },
      actions: [], peerActions: [], receipts: receipts.filter(r => r.via !== 'Foreground'), nativePosts: ctx.getNativePosts ? ctx.getNativePosts() : (ctx.nativePosts ?? null),
      foreground: { initialHwnd: ctx.initialForegroundHwnd ?? null, trajectory },
      notices, interventions: [],
      outcome: { ...baseOutcome, status: 'isolation-refused', isolationRefused: true },
    }
  }

  const plan = ctx.plan ?? buildPlanForScenario(spec)
  const interventionKind = spec.interference ?? meta.interference
  const offset = spec.interventionOffsetMs ?? 20
  let interventionResult = null, interventionError = null

  const batchPromise = ctx.runBatch(plan)
  const jobs = [batchPromise]
  if (ctx.onInterventionWindow && interventionKind && interventionKind !== 'none') {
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
  receipts = receipts.filter(r => Number.isFinite(r.observedAt) && r.observedAt >= startAt - 50 && r.observedAt <= endAt + 100)
  const trajectory = receipts.filter(r => r.via === 'Foreground').map(r => ({ observedAt: r.observedAt, fromHwnd: r.fromHwnd, toHwnd: r.toHwnd }))
  const cleanReceipts = receipts.filter(r => r.via !== 'Foreground')
  const notices = ctx.collectNotices ? await ctx.collectNotices() : { observed: 'not-observed-in-mcp', rows: [] }
  const actions = batchOut?.actions ?? []
  const completed = actions.filter(a => a.result?.dispatched !== false && !a.errorCode).map(a => a.id)
  const busyOnly = actions.some(a => a.errorCode && /USER_ACTIVE|INPUT_GAP/.test(a.errorCode)) && completed.length < actions.length
  const expected = actions.map(a => a.id)

  return {
    id: spec.runTag ?? (spec.id + '-' + spec.variant + '-' + Math.round(startAt)),
    scenario: spec.id, variant: spec.variant, topology: { kind: spec.topologyKind },
    mode: spec.mode,
    provenance: { kind: spec.provenanceKind ?? 'offline-contract', buildKind: spec.buildKind ?? null, simulatedUserInput: spec.simulatedUserInput === true },
    coverage: { humanInterventionAuthorized: spec.humanInterventionAuthorized },
    clock: { domain: 'driver-monotonic-ms', aligned: true },
    windows: wins, runWindow: { startAt, endAt },
    actions, peerActions: interventionResult?.peerActions ?? [],
    receipts: cleanReceipts, nativePosts: ctx.getNativePosts ? ctx.getNativePosts() : (ctx.nativePosts ?? null),
    foreground: { initialHwnd: ctx.initialForegroundHwnd ?? null, trajectory, ...(ctx.independentForeground ? { independentContinuous: true } : {}) },
    notices,
    interventions: interventionResult?.interventions ?? (interventionKind && interventionKind !== 'none' ? [{ kind: interventionKind, observedAt: startAt + offset, evidence: 'schedule-only' }] : []),
    ...(interventionError ? { interventionError } : {}),
    batchTimers: { pauses: batchOut?.pauses ?? [], waits: batchOut?.waits ?? [], notes: batchOut?.notes ?? [] },
    outcome: {
      ...baseOutcome,
      status: completed.length === expected.length ? 'completed' : busyOnly ? 'busy-refused' : 'partial-or-stopped',
      completedSteps: completed, expectedSteps: expected,
      submitCountB: cleanReceipts.filter(r => r.field === 'submitB' && r.via === 'Click').length,
      isolationClaimed: Boolean(spec.isolationClaimed),
      isolationRefused: Boolean(spec.isolationRefused),
      stopReason: spec.stopReason ?? null,
      reportedAsTakeover: Boolean(spec.reportedAsTakeover),
    },
  }
}
