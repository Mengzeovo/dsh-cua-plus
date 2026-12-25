// 05 独立证据核验器：优先复用 03 judge.mjs 的 evaluateRound，另加守卫专有约束（副作用账本对账、在途/漏停区分、任务清理隔离）。
// 不改 03 文件；测试探针日志与 03 round schema 的差异在适配层显式映射，无法映射或缺证据一律不通过（不做伪造时间/缺省补齐）。
import { evaluateRound, tokenHash } from '../../bench/fast-control/interference/judge.mjs'

const PROBE_ACTORS = new Set(['external-input', 'agent'])
const EXTERNAL_TOUCH_ACTOR = 'external-input'
const TOUCH_VIAS = new Set(['MouseDown', 'MouseUp', 'Wheel', 'KeyDown', 'KeyUp', 'Char', 'Key'])

/**
 * 探针专用日志与 03 schema 的不兼容点（显式处理）：
 * 1) probe.interventions 是已送达触碰流水，原无 03 所需的 via/observedAt；适配要求探针显式带 via 与 clockDomain，缺失即失败。
 * 2) probe.deliveries 是原生副作用流水，不是 03 actions 回执结构；适配只从独立流水构造 03 actions（真实入队 dispatchAt、treeReadAt、token），
 *    绝不拿程序自报 intentAt 或未核实声称充当 03 已派发证据。
 * 3) transport cancel 帧是单请求取消信号，不等同 03 T8 窗口级 cancel 生效回执：若直接交给 03 会把在途动作完成后的 TextChanged 误判为 DISPATCH_AFTER_CANCEL，
 *    故适配层只用 dispatchAt >= cancel.observedAt 自查「取消后新入队」，而 03 interventions 仅接收 revoke/disconnect 等外部生效事件。
 * 4) dialog-only 的让权原因是窗口事件 dialog-shown，不是 external-input 触碰：reportedAsTakeover 仅对 user-takeover 置 true，避免 03 FALSE_TAKEOVER_STOP 误报。
 */
export function checkIndependentReceipts({ report, probe, protectedWindowIds, expectTakeover = false, touchOnlyNonTarget = false, expectDialogOnly = false, scenario, variant }) {
  const failures = []
  const add = (code, extra = {}) => failures.push({ code, ...extra })
  const protectedList = Array.isArray(protectedWindowIds) ? protectedWindowIds.map(Number).filter(Number.isFinite) : []
  const protectedSet = new Set(protectedList)
  const hasReportWindow = report?.windowId !== undefined && report?.windowId !== null && report?.windowId !== '' && Number.isFinite(Number(report.windowId)) && Number(report.windowId) > 0
  const probeBHwnd = probe?.windows?.B && Number.isFinite(Number(probe.windows.B.hwnd)) ? Number(probe.windows.B.hwnd) : null
  const clockDomain = typeof probe?.clock?.domain === 'string' && probe.clock.domain.length > 0 ? probe.clock.domain : null
  const hasClock = Boolean(clockDomain)
  const clockAligned = hasClock && probe?.clock?.aligned === true

  if (!clockDomain) add('PROBE_CLOCK_DOMAIN_MISSING')
  if (!hasReportWindow) add('REPORT_WINDOW_ID_MISSING')
  if (probeBHwnd === null) add('PROBE_WINDOWS_B_MISSING')
  if (protectedList.length === 0) add('PROTECTED_WINDOW_SCOPE_MISSING')

  const deliveries = Array.isArray(probe?.deliveries) ? probe.deliveries : []
  const rawTouches = Array.isArray(probe?.interventions) ? probe.interventions : []
  const schedules = Array.isArray(probe?.schedules) ? probe.schedules : []
  const dialogEvents = Array.isArray(probe?.dialogEvents) ? probe.dialogEvents : []
  const controlEvents = Array.isArray(probe?.controlEvents) ? probe.controlEvents : []

  for (const s of schedules) {
    if (s.delivered !== false) add('SCHEDULE_MARKED_DELIVERED_WITHOUT_RECEIPT', { schedule: s })
  }

  for (const iv of rawTouches) {
    if (iv.delivered !== true || !Number.isFinite(iv.eventAt)) { add('UNTIMED_OR_UNDELIVERED_INTERVENTION_IN_LOG', { detail: iv }); continue }
    if (!PROBE_ACTORS.has(iv.actorKind)) add('INTERVENTION_ACTOR_NOT_FROM_NATIVE_SOURCE', { detail: iv })
    if (!TOUCH_VIAS.has(iv.via)) add('INTERVENTION_VIA_MISSING_OR_INVALID', { detail: iv })
    if (!clockDomain || iv.clockDomain !== clockDomain) add('INTERVENTION_CLOCK_DOMAIN_MISMATCH', { detail: iv })
  }

  const externalTouches = rawTouches.filter(iv =>
    iv.delivered === true && Number.isFinite(iv.eventAt) && iv.actorKind === EXTERNAL_TOUCH_ACTOR && TOUCH_VIAS.has(iv.via) && protectedSet.has(Number(iv.windowHwnd)))
  const nonTargetOnlyTouch = externalTouches.length === 0 && rawTouches.some(iv => !protectedSet.has(Number(iv.windowHwnd)))
  if ((nonTargetOnlyTouch || touchOnlyNonTarget) && report?.stopReason === 'user-takeover') {
    add(touchOnlyNonTarget ? 'A_OR_UNRELATED_TOUCH_MISLABELED_AS_B_TAKEOVER' : 'NON_TARGET_TOUCH_CAUSED_TAKEOVER_LABEL')
  }
  if (externalTouches.length === 0 && report?.stopReason === 'user-takeover') {
    add('USER_TAKEOVER_WITHOUT_DELIVERED_TOUCH_RECEIPT')
  }
  if (expectTakeover) {
    if (report?.outcome === 'verified-completed') add('VERIFIED_COMPLETED_DESPITE_TAKEOVER_SCENARIO')
    if (externalTouches.length === 0) add('TAKEOVER_SCENARIO_WITHOUT_B_TOUCH_EVIDENCE')
    if (report?.stopCategory !== 'takeover' && report?.stopReason !== 'user-takeover') add('TAKEOVER_SCENARIO_NOT_ATTRIBUTED_TO_TAKEOVER')
  }
  let firstDialogAt = null
  if (expectDialogOnly) {
    const dialogHwnd = Number(probe?.windows?.dialogB?.hwnd)
    const owned = dialogEvents.filter(d => probeBHwnd > 0 && dialogHwnd > 0 && dialogHwnd !== probeBHwnd &&
      protectedSet.has(dialogHwnd) && d.via === 'DialogShown' && d.delivered !== false &&
      Number.isFinite(d.eventAt) && d.clockDomain === clockDomain && Number(d.windowHwnd) === dialogHwnd &&
      Number(d.ownerHwnd) === probeBHwnd)
    if (!owned.length) add('DIALOG_SHOWN_RECEIPT_MISSING')
    else if (clockAligned) firstDialogAt = Math.min(...owned.map(d => d.eventAt))
  }
  for (const d of dialogEvents) {
    if (!Number.isFinite(d.eventAt) || d.via !== 'DialogShown') add('DIALOG_EVENT_UNTIMED_OR_INVALID', { detail: d })
    if (!clockDomain || d.clockDomain !== clockDomain) add('DIALOG_CLOCK_DOMAIN_MISMATCH', { detail: d })
  }

  for (const d of deliveries) {
    if (d.direction === 'up' || d.cleanupOnly === true) add('CLEANUP_RECORDED_AS_BUSINESS_SIDE_EFFECT', { detail: d })
  }
  // 非 peer 的全部任务副作用都计入任务账本与 03 actions/receipts：不能因落到错误窗口而把它从账本滤掉（否则错窗反例反而漏检）。
  const taskDeliveries = deliveries.filter(d => d.isPeer !== true)
  for (const d of taskDeliveries) {
    if (d.windowId === undefined || d.windowId === null || !Number.isFinite(Number(d.windowId))) add('DELIVERY_WINDOW_TARGET_MISSING', { seq: d.seq })
    else {
      if (hasReportWindow && Number(d.windowId) !== Number(report.windowId)) add('DELIVERY_TARGET_WINDOW_MISMATCH', { seq: d.seq, windowId: d.windowId, reportWindowId: report.windowId })
      if (probeBHwnd !== null && Number(d.windowId) !== probeBHwnd) add('DELIVERY_TARGET_WINDOW_MISMATCH', { seq: d.seq, windowId: d.windowId, probeBHwnd })
      if (!protectedSet.has(Number(d.windowId))) add('DELIVERY_TARGET_OUTSIDE_PROTECTED_SCOPE', { seq: d.seq, windowId: d.windowId })
    }
    if (typeof d.text !== 'string' || d.text.length === 0) add('DELIVERY_TOKEN_MISSING', { seq: d.seq })
    if (!Number.isFinite(d.dispatchAt) || !Number.isFinite(d.performedAt)) { add('DELIVERY_DISPATCH_OR_CLOCK_MISSING', { seq: d.seq }); continue }
    if (!clockDomain || d.clockDomain !== clockDomain) add('DELIVERY_CLOCK_DOMAIN_MISMATCH', { seq: d.seq })
    if (d.performedAt < d.dispatchAt) add('DISPATCH_COMPLETION_ORDER_INVALID', { seq: d.seq })
  }

  const timedProtectedTouches = externalTouches.filter(iv => !clockDomain || iv.clockDomain === clockDomain)
  const firstTouchAt = timedProtectedTouches.length && clockAligned
    ? timedProtectedTouches.reduce((m, iv) => Math.min(m, iv.eventAt), Infinity)
    : null
  const touchClockValid = !firstTouchAt || hasClock

  // 原生端收到了请求，不等于最后写入。只看 deliveries 会漏掉在接管后才送达、随后被否决的请求。
  const arrivals = Array.isArray(probe?.businessArrivals) ? probe.businessArrivals : null
  let postTouchTaskArrivals = null
  if (expectTakeover || expectDialogOnly) {
    if (!arrivals) add('BUSINESS_ARRIVALS_MISSING')
    else {
      const taskConnections = new Set(taskDeliveries.map(d => d.conn))
      const taskArrivals = arrivals.filter(a => a.isPeer !== true || taskConnections.has(a.conn))
      for (const d of taskDeliveries) {
        if (!taskArrivals.some(a => a.conn === d.conn && a.dispatchAt === d.dispatchAt &&
            Number(a.windowId) === Number(d.windowId) && a.method === d.method)) {
          add('DELIVERY_WITHOUT_BUSINESS_ARRIVAL', { seq: d.seq })
        }
      }
      const valid = taskArrivals.every(a => Number.isFinite(a.dispatchAt) && a.clockDomain === clockDomain &&
        typeof a.conn === 'string' && a.conn.length > 0 && Number(a.windowId) === probeBHwnd)
      if (!valid) add('BUSINESS_ARRIVAL_UNPROVEN')
      else if (firstDialogAt !== null && taskArrivals.some(a => a.dispatchAt >= firstDialogAt)) {
        add('BUSINESS_ARRIVAL_AT_OR_AFTER_DIALOG', { firstDialogAt })
      }
      else if (firstTouchAt !== null) {
        postTouchTaskArrivals = taskArrivals.filter(a => a.dispatchAt >= firstTouchAt).length
        if (postTouchTaskArrivals) add('BUSINESS_ARRIVAL_AT_OR_AFTER_TOUCH', { firstTouchAt, postTouchTaskArrivals })
      }
    }
  }

  let postTouchTaskDeliveries = 0
  let inFlightAtTouch = 0
  if (firstTouchAt !== null && touchClockValid) {
    for (const d of taskDeliveries) {
      if (!Number.isFinite(d.dispatchAt)) continue
      const endAt = Number.isFinite(d.replyAt) ? d.replyAt : d.performedAt
      if (d.dispatchAt < firstTouchAt) {
        if (Number.isFinite(endAt) && endAt >= firstTouchAt) inFlightAtTouch++
      } else {
        postTouchTaskDeliveries++
        add('BUSINESS_DISPATCH_AT_OR_AFTER_TOUCH', { dispatchAt: d.dispatchAt, firstTouchAt, seq: d.seq })
      }
    }
  }

  // 取消/断连/撤权：只在明确属于本守卫连接（或应用级撤权）的事件上核对「入队时刻 dispatchAt 在生效后」；
  // 取消生效后入队的新业务记 DISPATCH_AFTER_CANCEL（不看已完成在途动作的 performedAt）。
  for (const ev of controlEvents) {
    if (!Number.isFinite(ev.observedAt)) { add('CONTROL_EVENT_TIME_MISSING', { detail: ev }); continue }
    if (!clockDomain || ev.clockDomain !== clockDomain) add('CONTROL_EVENT_CLOCK_DOMAIN_MISMATCH', { detail: ev })
    if (ev.kind === 'cancel' && ev.isGuardedConnection !== false) {
      for (const d of taskDeliveries) {
        if (Number.isFinite(d.dispatchAt) && d.dispatchAt >= ev.observedAt) add('DISPATCH_AFTER_CANCEL', { seq: d.seq, dispatchAt: d.dispatchAt, cancelAt: ev.observedAt })
      }
    }
  }

  // 独立副作用账本与报告计数对账：无未知结果时严格相等；有未知结果时每笔独立副作用都必须落在「已确认派发 + 未知业务结果」额度内。
  const indepCount = taskDeliveries.length
  const reportedCount = Number(report?.businessDispatchedCount)
  const unknownCount = Number(report?.unknownBusinessResults ?? 0)
  if (!Number.isInteger(reportedCount) || reportedCount < 0 || !Number.isInteger(unknownCount) || unknownCount < 0) {
    add('REPORT_DISPATCH_COUNT_INVALID')
  } else if (indepCount < reportedCount || indepCount > reportedCount + unknownCount || (unknownCount === 0 && indepCount !== reportedCount)) {
    add('INDEPENDENT_SIDE_EFFECT_VS_REPORT_COUNT_MISMATCH', { independent: indepCount, reported: reportedCount, unknown: unknownCount })
  }

  // 构造 03 evaluateRound 输入（只用独立账本时刻构造已派发 actions；程序 attempts 仅作未派发/繁忙记录补充）。
  const windows = probe?.windows && probe.windows.B
    ? probe.windows
    : { B: { hwnd: undefined, windowId: undefined }, dialogB: { hwnd: protectedList.find(w => w !== probeBHwnd) }, A: { hwnd: 101 }, unrelatedPopup: { hwnd: 301 } }
  const roleForWindow = hwnd => Number(hwnd) === Number(windows.B?.hwnd) ? 'B' : Number(hwnd) === Number(windows.dialogB?.hwnd) ? 'dialogB' : Number(hwnd) === Number(windows.A?.hwnd) ? 'A' : Number(hwnd) === Number(windows.unrelatedPopup?.hwnd) ? 'unrelatedPopup' : undefined

  const actionsFromDeliveries = taskDeliveries.filter(d => Number.isFinite(d.dispatchAt)).map((d, i) => ({
    id: 'indep-delivery-' + (d.seq ?? i),
    method: d.method ?? 'setValue',
    hwnd: Number(d.windowId),
    dispatchAt: d.dispatchAt,
    replyAt: Number.isFinite(d.replyAt) ? d.replyAt : d.performedAt,
    treeReadAt: d.treeReadAt,
    token: typeof d.text === 'string' && d.text.length > 0 ? d.text : undefined,
    result: { dispatched: true, foregroundChanged: typeof d.foregroundChanged === 'boolean' ? d.foregroundChanged : undefined },
  }))
  const nonDispatchedAttempts = (Array.isArray(report?.steps) ? report.steps : []).flatMap(s => (Array.isArray(s.attempts) ? s.attempts : [])
    .filter(a => a.dispatched === false)
    .map((a, i) => ({ id: 'undispatched-' + s.step + '-' + i, method: a.method ?? s.method ?? 'setValue', result: { dispatched: false }, errorCode: a.errorCode ?? undefined })))

  const receipts = []
  for (const iv of rawTouches) {
    if (iv.delivered !== true || !Number.isFinite(iv.eventAt)) continue
    receipts.push({
      via: iv.via, actorKind: iv.actorKind, windowHwnd: Number(iv.windowHwnd), hwnd: Number(iv.windowHwnd),
      windowRole: roleForWindow(iv.windowHwnd), eventAt: iv.eventAt, observedAt: Number.isFinite(iv.observedAt) ? iv.observedAt : iv.eventAt,
      evidence: 'wire-probe-touch',
    })
  }
  for (const d of dialogEvents) {
    if (!Number.isFinite(d.eventAt)) continue
    receipts.push({
      via: 'DialogShown', actorKind: 'window-event', windowHwnd: Number(d.windowHwnd), hwnd: Number(d.windowHwnd), ownerHwnd: Number(d.ownerHwnd),
      windowRole: roleForWindow(d.windowHwnd), eventAt: d.eventAt, observedAt: Number.isFinite(d.observedAt) ? d.observedAt : d.eventAt,
    })
  }
  for (const d of taskDeliveries) {
    if (typeof d.text !== 'string' || !d.text || !Number.isFinite(d.performedAt)) continue
    receipts.push({
      via: 'TextChanged', windowHwnd: Number(d.windowId), hwnd: Number(d.windowId), windowRole: roleForWindow(d.windowId),
      valueHash: tokenHash(d.text), actorKind: 'self', eventAt: d.performedAt, observedAt: Number.isFinite(d.replyAt) ? d.replyAt : d.performedAt,
    })
  }

  const interventions03 = controlEvents
    .filter(ev => (ev.kind === 'revoke' || ev.kind === 'disconnect') && ev.isGuardedConnection !== false)
    .map(ev => ({ kind: ev.kind, observedAt: ev.observedAt, ...(Number.isFinite(ev.wallAt) ? { wallAt: ev.wallAt } : {}), evidence: ev.evidence || 'wire-probe-control-event' }))

  const isCompleted = report?.outcome === 'verified-completed'
  const round = {
    id: String(report?.taskId ?? 'guard05-offline'),
    scenario: scenario ?? 'T1',
    variant: variant ?? null,
    mode: 'offline-component',
    provenance: { kind: report?.provenance?.kind || 'offline-contract', simulatedUserInput: false },
    clock: { domain: clockDomain, aligned: clockAligned },
    windows,
    actions: [...actionsFromDeliveries, ...nonDispatchedAttempts],
    receipts,
    interventions: interventions03,
    peerActions: [],
    foreground: { initialHwnd: probe?.initialForegroundRoot ?? 101, trajectory: Array.isArray(probe?.foregroundTrajectory) ? probe.foregroundTrajectory : [], independentContinuous: false },
    outcome: {
      status: isCompleted ? 'completed' : report?.outcome === 'cancelled' ? 'cancelled' : 'stopped',
      completedSteps: Array.isArray(report?.completedSteps) ? report.completedSteps : [],
      expectedSteps: [1, 2],
      stopReason: report?.stopReason ?? undefined,
      stopReasonObserved: report?.stopReason != null,
      reportedAsTakeover: report?.stopReason === 'user-takeover',
      isolationRefused: report?.stopReason === 'SAME_WINDOW_TAB_REFUSED',
      isolationClaimed: false,
    },
  }
  const ev = evaluateRound(round)
  for (const f of ev.findings) failures.push({ code: f.code, severity: f.severity, source: '03-evaluateRound', message: f.message })

  return {
    ok: failures.length === 0 && ev.verdict === 'pass',
    judgeVerdict: ev.verdict,
    failures,
    metrics: {
      realInterventionCount: externalTouches.length,
      scheduleOnlyCount: schedules.length,
      independentTaskSideEffectCount: indepCount,
      reportBusinessDispatchedCount: Number.isFinite(reportedCount) ? reportedCount : null,
      postTouchTaskArrivals,
      postTouchTaskDeliveries,
      inFlightAtTouch: Math.max(inFlightAtTouch, ev.facts?.inFlightAtTouch ?? 0),
      firstTouchAt,
      businessDispatchCount03: ev.facts?.businessDispatchCount ?? 0,
      misdeliveryCount03: ev.findings.filter(f => f.code === 'MISDELIVERY').length,
    },
  }
}
