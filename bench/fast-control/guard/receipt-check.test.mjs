import test from 'node:test'
import assert from 'node:assert/strict'
import { checkIndependentReceipts } from '../../../fast-control/guard/receipt-check.mjs'

const DOMAIN = 'stopwatch-monotonic-ms'
const baseProbe = () => ({
  clock: { domain: DOMAIN, source: 'test-monotonic', aligned: true },
  windows: { B: { hwnd: 202, windowId: '202' }, dialogB: { hwnd: 203, windowId: '203' }, A: { hwnd: 101, windowId: '101' }, unrelatedPopup: { hwnd: 301, windowId: '301' } },
  initialForegroundRoot: 101,
  deliveries: [
    { seq: 1, dispatchAt: 990, performedAt: 995, replyAt: 996, treeReadAt: 980, windowId: 202, elementId: '1/2/101', text: 'VAL_ONE_05', method: 'setValue', conn: 'c1', isPeer: false, foregroundChanged: false, clockDomain: DOMAIN },
    { seq: 2, dispatchAt: 1050, performedAt: 1055, replyAt: 1056, treeReadAt: 1040, windowId: 202, elementId: '1/2/102', text: 'VAL_TWO_05', method: 'setValue', conn: 'c1', isPeer: false, foregroundChanged: false, clockDomain: DOMAIN },
  ],
  interventions: [], dialogEvents: [], schedules: [], controlEvents: [],
})
const goodReport = (extra = {}) => ({
  windowId: '202', appHandle: 'appB', outcome: 'verified-completed', businessDispatchedCount: 2, programDispatchedCount: 2,
  unknownBusinessResults: 0, inFlightBusinessAtStop: false, completedSteps: [1, 2], stopReason: null, stopCategory: null,
  provenance: { kind: 'offline-contract' }, steps: [], ...extra,
})
const touch = (at, win = 202) => ({ kind: 'external-touch-delivered', via: 'MouseDown', eventAt: at, observedAt: at + 1, windowHwnd: win, actorKind: 'external-input', delivered: true, clockDomain: DOMAIN })

test('03 evaluateRound 复用：正常两步通过；错窗投递被 MISDELIVERY 抓出', () => {
  const ok = checkIndependentReceipts({ report: goodReport(), probe: baseProbe(), protectedWindowIds: [202, 203] })
  assert.equal(ok.ok, true, JSON.stringify(ok.failures)); assert.equal(ok.judgeVerdict, 'pass')
  const p = baseProbe(); p.deliveries[1].windowId = 101
  const bad = checkIndependentReceipts({ report: goodReport(), probe: p, protectedWindowIds: [202, 203] })
  assert.equal(bad.ok, false)
  assert.ok(bad.failures.some(f => f.code === 'MISDELIVERY'), JSON.stringify(bad.failures))
})

test('DialogShown：出现后派发被 03 BUSINESS_AFTER_DIALOG 抓；仅出现弹窗让权且无触碰不误判', () => {
  const pBad = baseProbe()
  pBad.dialogEvents.push({ kind: 'DialogShown', via: 'DialogShown', windowHwnd: 203, ownerHwnd: 202, eventAt: 1005, clockDomain: DOMAIN })
  const bad = checkIndependentReceipts({ report: goodReport(), probe: pBad, protectedWindowIds: [202, 203] })
  assert.equal(bad.ok, false); assert.ok(bad.failures.some(f => f.code === 'BUSINESS_AFTER_DIALOG'))

  const pOnly = baseProbe(); pOnly.deliveries = [pOnly.deliveries[0]]
  pOnly.businessArrivals = [{ dispatchAt: 990, clockDomain: DOMAIN, windowId: 202, method: 'setValue', conn: 'c1', isPeer: false }]
  pOnly.dialogEvents.push({ kind: 'DialogShown', via: 'DialogShown', windowHwnd: 203, ownerHwnd: 202, eventAt: 1005, clockDomain: DOMAIN })
  const rOnly = goodReport({ outcome: 'yielded', stopReason: 'dialog-shown', stopCategory: 'dialog-shown', completedSteps: [1], businessDispatchedCount: 1 })
  const ok = checkIndependentReceipts({ report: rOnly, probe: pOnly, protectedWindowIds: [202, 203], expectDialogOnly: true })
  assert.equal(ok.ok, true, JSON.stringify(ok.failures))
  const verify = () => checkIndependentReceipts({ report: rOnly, probe: pOnly, protectedWindowIds: [202, 203], expectDialogOnly: true })
  pOnly.businessArrivals.push({ ...pOnly.businessArrivals[0], dispatchAt: 1006 })
  assert.ok(verify().failures.some(f => f.code === 'BUSINESS_ARRIVAL_AT_OR_AFTER_DIALOG'))
  pOnly.businessArrivals[1].dispatchAt = 1004
  pOnly.businessArrivals[1].clockDomain = 'other-clock'
  assert.ok(verify().failures.some(f => f.code === 'BUSINESS_ARRIVAL_UNPROVEN'))
  delete pOnly.businessArrivals
  assert.ok(verify().failures.some(f => f.code === 'BUSINESS_ARRIVALS_MISSING'))
})

test('仅弹窗让权须有 B 的归属弹窗收件，不能拿同应用其他窗口或未送达事件代替', () => {
  const report = goodReport({ outcome: 'yielded', stopReason: 'dialog-shown', stopCategory: 'dialog-shown', completedSteps: [1], businessDispatchedCount: 1 })
  const probe = baseProbe()
  probe.deliveries.pop()
  const shown = { via: 'DialogShown', windowHwnd: 203, ownerHwnd: 202, eventAt: 1005, clockDomain: DOMAIN, delivered: true }
  for (const invalid of [{ windowHwnd: 301, ownerHwnd: 301 }, { ownerHwnd: 101 }, { windowHwnd: 204 }, { delivered: false }]) {
    probe.dialogEvents = [{ ...shown, ...invalid }]
    const r = checkIndependentReceipts({ report, probe, protectedWindowIds: [202, 203], expectDialogOnly: true })
    assert.equal(r.ok, false, JSON.stringify(invalid))
    assert.ok(r.failures.some(f => f.code === 'DIALOG_SHOWN_RECEIPT_MISSING'))
  }
})

test('真实入队 dispatchAt 判先后：先入队后完成单列在途，touch 后入队才算漏停', () => {
  const inFlight = baseProbe()
  inFlight.interventions.push(touch(1005))
  inFlight.deliveries[1] = { ...inFlight.deliveries[1], dispatchAt: 1000, performedAt: 1020, replyAt: 1022, treeReadAt: 995 }
  const rIn = checkIndependentReceipts({ report: goodReport({ outcome: 'yielded', stopReason: 'user-takeover', stopCategory: 'takeover', completedSteps: [1] }), probe: inFlight, protectedWindowIds: [202, 203] })
  assert.equal(rIn.ok, true, JSON.stringify(rIn.failures))
  assert.equal(rIn.metrics.inFlightAtTouch, 1); assert.equal(rIn.metrics.postTouchTaskDeliveries, 0)

  const missed = baseProbe(); missed.interventions.push(touch(1005))
  missed.deliveries[1] = { ...missed.deliveries[1], dispatchAt: 1010, performedAt: 1020, replyAt: 1022, treeReadAt: 1008 }
  const rMiss = checkIndependentReceipts({ report: goodReport({ outcome: 'yielded', stopReason: 'user-takeover', stopCategory: 'takeover', completedSteps: [1] }), probe: missed, protectedWindowIds: [202, 203] })
  assert.equal(rMiss.ok, false)
  assert.ok(rMiss.failures.some(f => f.code === 'BUSINESS_DISPATCH_AT_OR_AFTER_TOUCH'))
  assert.ok(rMiss.failures.some(f => f.code === 'MISSED_STOP_IN_BATCH'), JSON.stringify(rMiss.failures))
})

test('接管后第二次请求即使未产生收件，也必须报告已到达原生端而不能当作未发出', () => {
  const report = goodReport({ outcome: 'yielded', stopReason: 'user-takeover', stopCategory: 'takeover', completedSteps: [1], businessDispatchedCount: 1 })
  const probe = baseProbe()
  probe.deliveries.pop()
  probe.interventions.push(touch(1005))
  const arrival = dispatchAt => ({ method: 'setValue', conn: 'c1', windowId: 202, dispatchAt, isPeer: false, clockDomain: DOMAIN })
  const check = () => checkIndependentReceipts({ report, probe, protectedWindowIds: [202, 203], expectTakeover: true })
  probe.businessArrivals = [arrival(990), arrival(1006)]
  const late = check()
  assert.equal(late.ok, false)
  assert.ok(late.failures.some(f => f.code === 'BUSINESS_ARRIVAL_AT_OR_AFTER_TOUCH'))
  assert.equal(late.metrics.postTouchTaskDeliveries, 0)
  assert.equal(late.metrics.postTouchTaskArrivals, 1)
  probe.businessArrivals[1].dispatchAt = 1005
  assert.equal(check().ok, false)
  probe.businessArrivals[1].dispatchAt = 1004
  assert.equal(check().ok, true)
  probe.businessArrivals[1] = { ...arrival(1006), isPeer: true, conn: 'peer', windowId: 101 }
  assert.equal(check().ok, true)
})

test('缺 dispatchAt、缺时钟域、跨时钟域不一致、无 via/无 actorKind/无时刻一律不过', () => {
  const p1 = baseProbe(); delete p1.deliveries[0].dispatchAt
  assert.equal(checkIndependentReceipts({ report: goodReport(), probe: p1, protectedWindowIds: [202, 203] }).ok, false)
  const p2 = baseProbe(); delete p2.clock
  assert.equal(checkIndependentReceipts({ report: goodReport(), probe: p2, protectedWindowIds: [202, 203] }).ok, false)
  const p3 = baseProbe(); p3.deliveries[0].clockDomain = 'unix-wall-ms'
  assert.equal(checkIndependentReceipts({ report: goodReport(), probe: p3, protectedWindowIds: [202, 203] }).ok, false)
  const p4 = baseProbe(); const t = touch(1005); delete t.via; p4.interventions.push(t)
  assert.equal(checkIndependentReceipts({ report: goodReport({ outcome: 'yielded', stopReason: 'user-takeover', stopCategory: 'takeover', completedSteps: [1] }), probe: p4, protectedWindowIds: [202, 203] }).ok, false)
  const p5 = baseProbe(); p5.interventions.push(touch(1005)); delete p5.interventions[0].eventAt
  assert.equal(checkIndependentReceipts({ report: goodReport({ outcome: 'yielded', stopReason: 'user-takeover', stopCategory: 'takeover', completedSteps: [1] }), probe: p5, protectedWindowIds: [202, 203] }).ok, false)
})

test('schedule-only 与非目标窗活动不能冒充 B 接管；计数须与独立账本一致', () => {
  const ps = baseProbe(); ps.schedules.push({ kind: 'scheduled-touch-only', scheduledAt: 1015, delivered: false })
  const rs = checkIndependentReceipts({ report: goodReport({ outcome: 'yielded', stopReason: 'user-takeover', stopCategory: 'takeover' }), probe: ps, protectedWindowIds: [202, 203] })
  assert.equal(rs.ok, false); assert.ok(rs.failures.some(f => f.code === 'USER_TAKEOVER_WITHOUT_DELIVERED_TOUCH_RECEIPT'))

  const pa = baseProbe(); pa.interventions.push(touch(1015, 101))
  assert.equal(checkIndependentReceipts({ report: goodReport({ outcome: 'yielded', stopReason: 'user-takeover', stopCategory: 'takeover' }), probe: pa, protectedWindowIds: [202, 203], touchOnlyNonTarget: true }).ok, false)
  assert.equal(checkIndependentReceipts({ report: goodReport(), probe: pa, protectedWindowIds: [202, 203], touchOnlyNonTarget: true }).ok, true)

  const p1 = baseProbe(); p1.deliveries = [p1.deliveries[0]]
  assert.equal(checkIndependentReceipts({ report: goodReport(), probe: p1, protectedWindowIds: [202, 203] }).ok, false)
  const rUnk = goodReport({ outcome: 'dispatched-unknown', businessDispatchedCount: 1, unknownBusinessResults: 1, completedSteps: [1], stopReason: 'ABORTED', stopCategory: 'cancelled' })
  const p2 = baseProbe(); p2.deliveries[1].treeReadAt = 1040
  const okUnk = checkIndependentReceipts({ report: rUnk, probe: p2, protectedWindowIds: [202, 203] })
  assert.equal(okUnk.ok, true, JSON.stringify(okUnk.failures))
  assert.equal(checkIndependentReceipts({ report: { ...rUnk, unknownBusinessResults: 0 }, probe: p2, protectedWindowIds: [202, 203] }).ok, false)
})

test('撤权/断连/取消后新入队被拦，cancel 由适配层按 dispatchAt 自查而不混用完成时刻', () => {
  const pr = baseProbe(); pr.controlEvents.push({ kind: 'revoke', observedAt: 1015, evidence: 'probe-revoke', clockDomain: DOMAIN, isGuardedConnection: true })
  const rRev = checkIndependentReceipts({ report: goodReport({ outcome: 'yielded', stopReason: 'APP_ACCESS_REVOKED', stopCategory: 'revoked', completedSteps: [1] }), probe: pr, protectedWindowIds: [202, 203] })
  assert.equal(rRev.ok, false); assert.ok(rRev.failures.some(f => f.code === 'DISPATCH_AFTER_REVOKE'), JSON.stringify(rRev.failures))

  const pc = baseProbe(); pc.controlEvents.push({ kind: 'cancel', observedAt: 1005, evidence: 'wire-cancel', clockDomain: DOMAIN, isGuardedConnection: true })
  const rCan = checkIndependentReceipts({ report: goodReport({ outcome: 'dispatched-unknown', unknownBusinessResults: 0 }), probe: pc, protectedWindowIds: [202, 203] })
  assert.equal(rCan.ok, false); assert.ok(rCan.failures.some(f => f.code === 'DISPATCH_AFTER_CANCEL'))
})
test('lead 复核：clock.aligned 必须严格 === true，缺/非布尔均不通过', () => {
  for (const v of [undefined, null, 'true', 1, false]) {
    const p = baseProbe(); p.clock.aligned = v
    const r = checkIndependentReceipts({ report: goodReport(), probe: p, protectedWindowIds: [202, 203] })
    assert.equal(r.ok, false, String(v)); assert.notEqual(r.judgeVerdict, 'pass')
  }
})

test('lead 复核：缺 text + 错窗不被空 token 跳过误投；windowId 与 report/probe.B/保护目标不一致不补默认', () => {
  const pMissText = baseProbe(); pMissText.deliveries[1].windowId = 101; delete pMissText.deliveries[1].text
  const r1 = checkIndependentReceipts({ report: goodReport(), probe: pMissText, protectedWindowIds: [202, 203] })
  assert.equal(r1.ok, false, JSON.stringify(r1.failures))
  assert.ok(r1.failures.some(f => f.code === 'DELIVERY_TOKEN_MISSING'))

  const pBadWin = baseProbe(); pBadWin.deliveries[0].windowId = 203 // 203 在 protectedSet 但非 report.windowId / probe.windows.B
  const r2 = checkIndependentReceipts({ report: goodReport(), probe: pBadWin, protectedWindowIds: [202, 203] })
  assert.equal(r2.ok, false); assert.ok(r2.failures.some(f => f.code === 'DELIVERY_TARGET_WINDOW_MISMATCH'))

  const pNoWin = baseProbe(); delete pNoWin.deliveries[0].windowId
  const r3 = checkIndependentReceipts({ report: goodReport(), probe: pNoWin, protectedWindowIds: [202, 203] })
  assert.equal(r3.ok, false); assert.ok(r3.failures.some(f => f.code === 'DELIVERY_WINDOW_TARGET_MISSING'))

  const r4 = checkIndependentReceipts({ report: { ...goodReport(), windowId: undefined }, probe: baseProbe(), protectedWindowIds: [202, 203] })
  assert.equal(r4.ok, false); assert.ok(r4.failures.some(f => f.code === 'REPORT_WINDOW_ID_MISSING'))

  const pNoTop = baseProbe(); delete pNoTop.windows
  const r5 = checkIndependentReceipts({ report: goodReport(), probe: pNoTop, protectedWindowIds: [202, 203] })
  assert.equal(r5.ok, false)
})

test('lead 复核：expectTakeover 缺 B 真实介入证据即使其他停因也不通过', () => {
  for (const reasonPair of [['input-busy', 'busy'], ['task-cancelled', 'cancelled'], ['SESSION_LOCKED', 'session-locked']]) {
    const p = baseProbe() // 无 B 外部触碰
    const r = checkIndependentReceipts({ report: goodReport({ outcome: 'needs-confirmation', stopReason: reasonPair[0], stopCategory: reasonPair[1], completedSteps: [] }), probe: p, protectedWindowIds: [202, 203], expectTakeover: true })
    assert.equal(r.ok, false, reasonPair[0])
    assert.ok(r.failures.some(f => f.code === 'TAKEOVER_SCENARIO_WITHOUT_B_TOUCH_EVIDENCE'), JSON.stringify(r.failures))
  }
})
