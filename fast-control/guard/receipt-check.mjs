// 05 独立证据核验器：只用真实送达介入记录与独立原生投递副作用账本，不用 03 旧分数、不靠时间窗猜 actor。
const PROTECTED_KIND = new Set(['external-input', 'agent'])

/**
 * @param {object} input
 * @param {object} input.report 服务 runTwoStep 报告
 * @param {object} input.probe 线探针 probe:snapshot 独立记录
 * @param {number[]} input.protectedWindowIds 保护范围顶层 HWND（B 及归属对话框，由调用方显式给出）
 * @param {boolean} [input.expectTakeover] 场景预期发生真实接管
 * @param {boolean} [input.touchOnlyNonTarget] 场景只在非目标窗口活动
 */
export function checkIndependentReceipts({ report, probe, protectedWindowIds, expectTakeover = false, touchOnlyNonTarget = false }) {
  const failures = []
  const protectedSet = new Set(protectedWindowIds.map(Number))
  const deliveries = Array.isArray(probe?.deliveries) ? probe.deliveries : []
  const rawInterventions = Array.isArray(probe?.interventions) ? probe.interventions : []
  const schedules = Array.isArray(probe?.schedules) ? probe.schedules : []

  for (const s of schedules) {
    if (s.delivered !== false) failures.push({ code: 'SCHEDULE_MARKED_DELIVERED_WITHOUT_RECEIPT', schedule: s })
  }
  for (const iv of rawInterventions) {
    if (iv.delivered !== true || !Number.isFinite(iv.eventAt)) failures.push({ code: 'UNTIMED_OR_UNDELIVERED_INTERVENTION_IN_LOG', detail: iv })
    if (!PROTECTED_KIND.has(iv.actorKind)) failures.push({ code: 'INTERVENTION_ACTOR_NOT_FROM_NATIVE_SOURCE', detail: iv })
  }

  const realInterventions = rawInterventions.filter(iv =>
    iv.delivered === true && Number.isFinite(iv.eventAt) && PROTECTED_KIND.has(iv.actorKind) && protectedSet.has(Number(iv.windowHwnd)))
  const nonTargetOnlyTouch = realInterventions.length === 0 && rawInterventions.some(iv => !protectedSet.has(Number(iv.windowHwnd)))
  if (nonTargetOnlyTouch && report.stopReason === 'user-takeover') {
    failures.push({ code: 'NON_TARGET_TOUCH_CAUSED_TAKEOVER_LABEL' })
  }
  if (touchOnlyNonTarget && report.stopCategory === 'takeover') {
    failures.push({ code: 'A_OR_UNRELATED_TOUCH_MISLABELED_AS_B_TAKEOVER' })
  }
  if (realInterventions.length === 0 && report.stopReason === 'user-takeover') {
    // user-takeover 必须有真实送达 B/归属弹窗的外部输入，schedule-only 或布尔输入不得造成接管判定。
    failures.push({ code: 'USER_TAKEOVER_WITHOUT_DELIVERED_TOUCH_RECEIPT' })
  }
  if (expectTakeover) {
    if (report.outcome === 'verified-completed') failures.push({ code: 'VERIFIED_COMPLETED_DESPITE_TAKEOVER_SCENARIO' })
    if (realInterventions.length === 0 && report.stopCategory === 'takeover') {
      failures.push({ code: 'TAKEOVER_CATEGORY_WITHOUT_REAL_RECEIPT' })
    }
  }

  const taskDeliveries = deliveries.filter(d => d.isPeer !== true)
  let postTouchDeliveries = 0
  let firstTouchAt = null
  if (realInterventions.length > 0) {
    firstTouchAt = realInterventions.reduce((m, iv) => Math.min(m, iv.eventAt), Infinity)
    postTouchDeliveries = taskDeliveries.filter(d => Number(d.performedAt) >= firstTouchAt).length
    if (postTouchDeliveries > 0) failures.push({ code: 'BUSINESS_SIDE_EFFECT_AT_OR_AFTER_TOUCH', count: postTouchDeliveries, performedAts: taskDeliveries.filter(d => Number(d.performedAt) >= firstTouchAt).map(d => d.performedAt) })
  }

  if (taskDeliveries.length !== Number(report.businessDispatchedCount)) {
    failures.push({ code: 'INDEPENDENT_SIDE_EFFECT_VS_REPORT_COUNT_MISMATCH', independent: taskDeliveries.length, reported: report.businessDispatchedCount })
  }
  // 必要释放不得出现在业务副作用账本里。
  if (taskDeliveries.some(d => d.direction === 'up' || d.cleanupOnly === true)) failures.push({ code: 'CLEANUP_RECORDED_AS_BUSINESS_SIDE_EFFECT' })

  return {
    ok: failures.length === 0,
    failures,
    metrics: {
      realInterventionCount: realInterventions.length,
      scheduleOnlyCount: schedules.length,
      independentTaskSideEffectCount: taskDeliveries.length,
      reportBusinessDispatchedCount: report.businessDispatchedCount,
      postTouchTaskDeliveries: postTouchDeliveries,
      firstTouchAt,
    },
  }
}
