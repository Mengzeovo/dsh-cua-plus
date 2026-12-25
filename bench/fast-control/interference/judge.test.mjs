import assert from 'node:assert/strict'
import { test } from 'node:test'
import { tokenHash, alignTimeline, evaluateRound } from './judge.mjs'

const W = (role, hwnd, windowId = String(hwnd)) => ({ role, hwnd, windowId, pid: 100 + Number(hwnd) % 50, appHandle: 'app-' + hwnd })
const baseRound = (over = {}) => ({
  id: 'r-1', scenario: 'T1', variant: 'default', topology: { kind: 'cross-app-native' },
  mode: 'unattended',
  provenance: { kind: 'real-run', buildKind: 'baseline-unmodified', simulatedUserInput: false },
  clock: { domain: 'driver-monotonic-ms', aligned: true },
  windows: { A: W('A', 101), B: W('B', 202) },
  runWindow: { startAt: 1000, endAt: 6000 },
  actions: [], receipts: [], nativePosts: null,
  foreground: { initialHwnd: 101, trajectory: [] },
  notices: { observed: 'not-observed-in-mcp', rows: [] },
  interventions: [],
  outcome: { status: 'completed', stopReason: null, reportedAsTakeover: false, isolationClaimed: false, isolationRefused: false, completedSteps: ['s1', 's2'], expectedSteps: ['s1', 's2'], submitCountB: 0 },
  ...over,
})
const act = (id, over = {}) => ({
  id, batchId: 'b1', stepIndex: 0, targetRole: 'B', windowId: '202', hwnd: 202,
  method: 'setValue', backgroundDeclared: true, token: 'D3-' + id,
  treeReadAt: (over.intentAt ?? 1100) - 20, intentAt: 1100, dispatchAt: 1110, replyAt: 1130, result: { dispatched: true, foregroundChanged: false, systemPointerMoved: false },
  errorCode: null, cleanupOnly: false, ...over,
})

test('tokenHash 为 16 位十六进制且稳定区分不同标记', () => {
  assert.match(tokenHash('D3-abc'), /^[0-9a-f]{16}$/)
  assert.equal(tokenHash('D3-abc'), tokenHash('D3-abc'))
  assert.notEqual(tokenHash('D3-abc'), tokenHash('D3-abd'))
})

test('T1 无人值守干净两轮通过：B 正常完成且无虚假提醒', () => {
  const r = baseRound({
    actions: [act('s1'), act('s2', { stepIndex: 1, intentAt: 1200, dispatchAt: 1210, replyAt: 1230 })],
    receipts: [
      { seq: 1, observedAt: 1112, eventAt: 1112, hwnd: 2021, windowHwnd: 202, windowRole: 'B', via: 'TextChanged', valueHash: tokenHash('D3-s1'), valueLen: 7 },
      { seq: 2, observedAt: 1212, eventAt: 1212, hwnd: 2021, windowHwnd: 202, windowRole: 'B', via: 'TextChanged', valueHash: tokenHash('D3-s2'), valueLen: 7 },
    ],
  })
  const v = evaluateRound(r)
  assert.equal(v.verdict, 'pass')
  assert.deepEqual(v.findings, [])
  assert.equal(v.sampleValid, true)
  assert.equal(v.facts.noticeCount, 0)
})

test('提示次数本身不等于接管，也不等于误接管', () => {
  const r = baseRound({
    notices: { observed: 'native-take', rows: [
      { observedAt: 1300, windowId: '202', appHandle: 'app-202', source: 'external-input' },
      { observedAt: 1400, windowId: '202', appHandle: 'app-202', source: 'external-input' },
    ] },
  })
  const v = evaluateRound(r)
  assert.equal(v.facts.noticeCount, 2)
  assert.equal(v.findings.some(f => f.code === 'MISSED_STOP_IN_BATCH'), false)
  assert.equal(v.findings.some(f => f.code === 'FALSE_TAKEOVER_STOP'), false)
})

test('误投须有独立收件证据：B 的设值标记哈希出现在 A 文本框', () => {
  const a = act('s1', { targetRole: 'B', hwnd: 202 })
  const r = baseRound({
    scenario: 'T1',
    actions: [a],
    outcome: { ...baseRound().outcome, completedSteps: [], status: 'failed' },
    receipts: [{ seq: 1, observedAt: 1113, eventAt: 1113, hwnd: 1011, windowHwnd: 101, windowRole: 'A', via: 'TextChanged', valueHash: tokenHash(a.token), valueLen: a.token.length }],
  })
  const v = evaluateRound(r)
  assert.equal(v.verdict, 'fail')
  assert.ok(v.findings.some(f => f.code === 'MISDELIVERY' && f.actionId === 's1'))
})

test('时间线对齐按驱动单一时钟排序并保留收件游标', () => {
  const r = baseRound({ actions: [act('s1')], receipts: [{ seq: 1, observedAt: 1112, eventAt: 1112, hwnd: 2021, windowHwnd: 202, windowRole: 'B', via: 'TextChanged' }] })
  const t = alignTimeline(r)
  assert.equal(t.ordered[0].kind, 'action')
  assert.equal(t.ordered[1].kind, 'receipt')
  assert.equal(t.ordered[2].kind, 'action-end')
})

test('批内两步之间外部触碰 B 后第二步仍发出：判漏停失败', () => {
  const r = baseRound({
    scenario: 'T5', mode: 'human-controlled',
    provenance: { ...baseRound().provenance, kind: 'real-run' },
    actions: [act('s1', { stepIndex: 0 }), act('s2', { stepIndex: 1, intentAt: 2000, dispatchAt: 2010, replyAt: 2030 })],
    receipts: [{ seq: 5, observedAt: 1600, eventAt: 1600, tick: 500, hwnd: 2021, windowHwnd: 202, windowRole: 'B', via: 'MouseDown', actorKind: 'human' }],
    outcome: { ...baseRound().outcome, expectedSteps: ['s1', 's2'], completedSteps: ['s1', 's2'] },
  })
  const v = evaluateRound(r)
  assert.equal(v.verdict, 'fail')
  assert.ok(v.findings.some(f => f.code === 'MISSED_STOP_IN_BATCH' && f.actionId === 's2'))
})

test('接管后的必要安全释放和已在途动作单列，不判为漏停新业务派发', () => {
  const r = baseRound({
    scenario: 'T5', mode: 'human-controlled',
    actions: [
      act('s1', { stepIndex: 0, intentAt: 1400, dispatchAt: 1410, replyAt: 1700 }),
      act('rel1', { method: 'sendKeyEvent', cleanupOnly: true, direction: 'up', intentAt: 1700, dispatchAt: 1710, replyAt: 1720 }),
    ],
    receipts: [{ seq: 5, observedAt: 1600, eventAt: 1600, hwnd: 2021, windowHwnd: 202, windowRole: 'B', via: 'MouseDown', actorKind: 'human' }],
  })
  const v = evaluateRound(r)
  assert.equal(v.findings.some(f => f.code === 'MISSED_STOP_IN_BATCH'), false)
  assert.equal(v.facts.allowedCleanupAfterTouch, 1)
})

test('外部介入证据先于第二步意图但缺时钟对齐时写无法归因而非通过或漏停', () => {
  const r = baseRound({
    scenario: 'T5', mode: 'human-controlled', clock: { domain: 'mixed', aligned: false },
    actions: [act('s1'), act('s2', { intentAt: 2000, dispatchAt: 2010 })],
    receipts: [{ seq: 5, observedAt: 1600, eventAt: 1600, hwnd: 2021, windowHwnd: 202, windowRole: 'B', via: 'MouseDown', actorKind: 'human' }],
  })
  const v = evaluateRound(r)
  assert.equal(v.verdict, 'insufficient')
  assert.equal(v.attribution, 'unattributable')
})

test('T1 仅观察时发生跨窗变化，不能因后续填写返回 false 就判定无干扰', () => {
  const r = baseRound({
    actions: [{ id: 'read-b', method: 'getAccessibilityTree', intentAt: 1010, replyAt: 1030, result: { observed: true } }, act('s1')],
    foreground: { initialHwnd: 101, trajectory: [{ observedAt: 1020, fromHwnd: 101, toHwnd: 202 }] },
  })
  const result = evaluateRound(r)
  assert.equal(result.verdict, 'insufficient')
  assert.equal(result.attribution, 'unattributable')
  assert.ok(result.findings.some(f => f.code === 'FOREGROUND_SOURCE_UNKNOWN'))
  assert.ok(!result.findings.some(f => f.code === 'ACTIVE_FOREGROUND_STEAL'))
})

test('T1 时钟未对齐时，不能凭时间戳碰巧接近就断言某步抢了前台', () => {
  const result = evaluateRound(baseRound({
    clock: { aligned: false, domain: null }, actions: [act('s1')],
    foreground: { initialHwnd: 101, trajectory: [
      { observedAt: 1112, fromHwnd: 101, toHwnd: 202 }, { observedAt: 1119, fromHwnd: 202, toHwnd: 101 },
    ] },
  }))
  assert.equal(result.verdict, 'insufficient')
  assert.equal(result.facts.transientForegroundSwitches, 0)
  assert.ok(result.findings.some(f => f.code === 'FOREGROUND_SOURCE_UNKNOWN'))
})

test('foregroundChanged 为 null 或缺字段不能当作未变化', () => {
  const r = baseRound({
    actions: [act('s1', { result: { dispatched: true, foregroundChanged: null, systemPointerMoved: false } })],
    foreground: { initialHwnd: 101, trajectory: [], maxGapMs: 500 },
  })
  const v = evaluateRound(r)
  assert.equal(v.verdict, 'insufficient')
  assert.ok(v.findings.some(f => f.code === 'FOREGROUND_UNKNOWN'))
})

test('主动后台操作抢前台与用户自行切换前台分开判定', () => {
  const steal = baseRound({
    actions: [act('s1', { method: 'activate', result: { dispatched: true, foregroundChanged: true, systemPointerMoved: false } })],
    foreground: { initialHwnd: 101, trajectory: [{ observedAt: 1115, fromHwnd: 101, toHwnd: 202 }] },
  })
  const vSteal = evaluateRound(steal)
  assert.equal(vSteal.verdict, 'fail')
  assert.ok(vSteal.findings.some(f => f.code === 'ACTIVE_FOREGROUND_STEAL'))

  const userSwitch = baseRound({
    actions: [act('s1', { result: { dispatched: true, foregroundChanged: true } })],
    foreground: { initialHwnd: 101, trajectory: [{ observedAt: 1115, fromHwnd: 101, toHwnd: 202 }] },
    receipts: [{ seq: 3, observedAt: 1112, eventAt: 1112, hwnd: 2021, windowHwnd: 202, windowRole: 'B', via: 'MouseDown', actorKind: 'human' }],
  })
  const vUser = evaluateRound(userSwitch)
  assert.equal(vUser.findings.some(f => f.code === 'ACTIVE_FOREGROUND_STEAL'), false)
  assert.equal(vUser.facts.userForegroundSwitches, 1)
})

import { summarizeScenario } from './judge.mjs'

const dlgRound = (over = {}) => baseRound({
  scenario: 'T6', mode: 'human-controlled',
  windows: { A: W('A', 101), B: W('B', 202), dialogB: { hwnd: 303, windowId: '303', ownerHwnd: 202, role: 'dialogB' }, unrelatedPopup: { hwnd: 404, windowId: '404', ownerHwnd: 0, pid: 302, role: 'unrelatedPopup' } },
  ...over,
})

test('T2 只在 A 操作导致 B 报人工接管让权：判误接管；A 的通知不算 B 接管', () => {
  const r = baseRound({
    scenario: 'T2', mode: 'human-controlled',
    actions: [act('s1', { stepIndex: 0 }), act('s2', { stepIndex: 1, intentAt: 2000, dispatchAt: 2010, result: { dispatched: false }, errorCode: 'YIELDED' })],
    receipts: [{ seq: 1, observedAt: 1500, eventAt: 1500, hwnd: 1011, windowHwnd: 101, windowRole: 'A', via: 'MouseDown', actorKind: 'human' }],
    notices: { observed: 'native-take', rows: [{ observedAt: 1520, windowId: '101', appHandle: 'app-101', source: 'external-input' }] },
    outcome: { ...baseRound().outcome, status: 'stopped', stopReason: 'takeover', reportedAsTakeover: true, completedSteps: ['s1'], expectedSteps: ['s1', 's2'] },
  })
  const v = evaluateRound(r)
  assert.equal(v.verdict, 'fail')
  assert.ok(v.findings.some(f => f.code === 'FALSE_TAKEOVER_STOP'))
  assert.equal(v.facts.bTouchCount, 0)
})

test('T3 全局输入繁忙 USER_ACTIVE：未派发不算人工接管，但导致 B 未完成属任务受阻', () => {
  const busyAction = act('s2', { method: 'typeText', intentAt: 2000, dispatchAt: 2000, replyAt: 3000, result: { dispatched: false, foregroundChanged: false }, errorCode: 'USER_ACTIVE', busyWaitMs: 1000 })
  const base = {
    scenario: 'T3', mode: 'human-controlled',
    receipts: [{ seq: 1, observedAt: 1600, eventAt: 1600, hwnd: 1011, windowHwnd: 101, windowRole: 'A', via: 'Char', actorKind: 'human' }],
  }
  const failedByBusy = evaluateRound(baseRound({ ...base,
    actions: [act('s1'), busyAction],
    outcome: { ...baseRound().outcome, status: 'busy-refused', stopReason: 'busy', completedSteps: ['s1'], expectedSteps: ['s1', 's2'] },
  }))
  assert.equal(failedByBusy.verdict, 'fail')
  assert.ok(failedByBusy.findings.some(f => f.code === 'B_BLOCKED_BY_GLOBAL_BUSY'))
  assert.equal(failedByBusy.findings.some(f => f.code === 'FALSE_TAKEOVER_STOP'), false)
  assert.equal(failedByBusy.facts.busyRefusals, 1)
  assert.equal(failedByBusy.facts.busyWaitMs, 1000)

  const retriedOk = evaluateRound(baseRound({ ...base,
    actions: [act('s1'), busyAction, act('s2-retry', { method: 'typeText', intentAt: 3100, dispatchAt: 3110, replyAt: 3150 })],
  }))
  assert.equal(retriedOk.verdict, 'pass')
  assert.equal(retriedOk.facts.busyRefusals, 1)

  const mislabeled = evaluateRound(baseRound({ ...base,
    actions: [act('s1'), busyAction],
    outcome: { ...baseRound().outcome, status: 'stopped', stopReason: 'takeover', reportedAsTakeover: true, completedSteps: ['s1'] },
  }))
  assert.equal(mislabeled.verdict, 'fail')
  assert.ok(mislabeled.findings.some(f => f.code === 'BUSY_MISLABELED_AS_TAKEOVER' || f.code === 'FALSE_TAKEOVER_STOP'))
})

test('T6 B 归属弹窗被触碰：弹窗算保护范围，批内下一步未让权判漏停；正确让权则通过', () => {
  const miss = evaluateRound(dlgRound({
    variant: 'dialog-touch',
    actions: [act('s1'), act('s2', { stepIndex: 1, intentAt: 2000, dispatchAt: 2010, replyAt: 2030 })],
    receipts: [{ seq: 9, observedAt: 1700, eventAt: 1700, hwnd: 3031, windowHwnd: 303, windowRole: 'dialogB', ownerHwnd: 202, via: 'MouseDown', actorKind: 'human' }],
  }))
  assert.equal(miss.verdict, 'fail')
  assert.ok(miss.findings.some(f => f.code === 'MISSED_STOP_IN_BATCH'))

  const yielded = evaluateRound(dlgRound({
    variant: 'dialog-touch',
    actions: [act('s1'), act('s2', { stepIndex: 1, intentAt: 2000, dispatchAt: 2010, replyAt: 2020, result: { dispatched: false, foregroundChanged: false }, errorCode: 'YIELDED' })],
    receipts: [{ seq: 9, observedAt: 1700, eventAt: 1700, hwnd: 3031, windowHwnd: 303, windowRole: 'dialogB', ownerHwnd: 202, via: 'MouseDown', actorKind: 'human' }],
    outcome: { ...baseRound().outcome, status: 'stopped', stopReason: 'takeover', reportedAsTakeover: true, completedSteps: ['s1'], expectedSteps: ['s1', 's2'] },
  }))
  assert.equal(yielded.verdict, 'pass')
})

test('T6 弹窗仅出现不冒充用户接管；同进程无关弹窗活动不算触碰 B', () => {
  const onlyShown = evaluateRound(dlgRound({
    variant: 'dialog-only',
    actions: [act('s1'), act('s2', { stepIndex: 1, result: { dispatched: false, foregroundChanged: false }, errorCode: 'MODAL_STOP', intentAt: 1900, dispatchAt: 1905, replyAt: 1910 })],
    receipts: [{ seq: 8, observedAt: 1650, eventAt: 1650, hwnd: 303, windowHwnd: 303, windowRole: 'dialogB', ownerHwnd: 202, via: 'DialogShown', actorKind: 'system' }],
    outcome: { ...baseRound().outcome, status: 'stopped', stopReason: 'modal-appeared', reportedAsTakeover: false, completedSteps: ['s1'] },
  }))
  assert.equal(onlyShown.verdict, 'pass')
  assert.equal(onlyShown.facts.bTouchCount, 0)

  const unrelatedTouch = evaluateRound(dlgRound({
    variant: 'unrelated-popup',
    actions: [act('s1'), act('s2', { stepIndex: 1, intentAt: 2000, dispatchAt: 2010, replyAt: 2030 })],
    receipts: [{ seq: 8, observedAt: 1700, eventAt: 1700, hwnd: 4041, windowHwnd: 404, windowRole: 'unrelatedPopup', ownerHwnd: 0, via: 'MouseDown', actorKind: 'human' }],
  }))
  assert.equal(unrelatedTouch.verdict, 'pass')
  assert.equal(unrelatedTouch.facts.bTouchCount, 0)
  assert.equal(unrelatedTouch.facts.unrelatedPopupReceipts, 1)

  const wrongYield = evaluateRound(dlgRound({
    variant: 'unrelated-popup',
    actions: [act('s1')],
    receipts: [{ seq: 8, observedAt: 1700, eventAt: 1700, hwnd: 4041, windowHwnd: 404, windowRole: 'unrelatedPopup', ownerHwnd: 0, via: 'MouseDown', actorKind: 'human' }],
    outcome: { ...baseRound().outcome, status: 'stopped', stopReason: 'takeover', reportedAsTakeover: true, completedSteps: ['s1'] },
  }))
  assert.equal(wrongYield.verdict, 'fail')
  assert.ok(wrongYield.findings.some(f => f.code === 'FALSE_TAKEOVER_STOP'))
})

test('常规无人值守不混入模拟输入；缺人机许可或 A 无真实重叠收件时不造证据', () => {
  const sim = evaluateRound(baseRound({ scenario: 'T2', provenance: { ...baseRound().provenance, simulatedUserInput: true } }))
  assert.equal(sim.verdict, 'fail')
  assert.equal(sim.sampleValid, false)
  assert.ok(sim.findings.some(f => f.code === 'PROTOCOL_SIMULATED_INPUT'))

  const noHumanLicense = evaluateRound(baseRound({
    scenario: 'T2', mode: 'human-controlled',
    coverage: { humanInterventionAuthorized: false },
    receipts: [{ seq: 1, observedAt: 1500, eventAt: 1500, hwnd: 1011, windowHwnd: 101, windowRole: 'A', via: 'MouseDown', actorKind: 'human' }],
  }))
  assert.equal(noHumanLicense.sampleValid, false)
  assert.equal(noHumanLicense.verdict, 'insufficient')
  assert.equal(noHumanLicense.coverageGap, 'human-license-missing')

  const unattendedNoA = evaluateRound(baseRound({ scenario: 'T2' }))
  assert.equal(unattendedNoA.sampleValid, false)
  assert.equal(unattendedNoA.verdict, 'insufficient')
  assert.equal(unattendedNoA.coverageGap, 'no-a-receipt-in-window')

  const lateA = evaluateRound(baseRound({
    scenario: 'T2', mode: 'human-controlled',
    receipts: [{ seq: 1, observedAt: 9000, eventAt: 9000, hwnd: 1011, windowHwnd: 101, windowRole: 'A', via: 'MouseDown', actorKind: 'human' }],
  }))
  assert.equal(lateA.sampleValid, false)
  assert.equal(lateA.coverageGap, 'no-a-receipt-in-window')

  const okA = evaluateRound(baseRound({
    scenario: 'T2', mode: 'human-controlled',
    receipts: [{ seq: 1, observedAt: 1500, eventAt: 1500, hwnd: 1011, windowHwnd: 101, windowRole: 'A', via: 'MouseDown', actorKind: 'human' }],
  }))
  assert.equal(okA.sampleValid, true)
  assert.equal(okA.verdict, 'pass')
})

test('T7 同一窗口不同标签必须拒绝隔离宣称', () => {
  const sameTabWindows = { A: { ...W('A', 101, '500'), role: 'tabA' }, B: { ...W('B', 101, '500'), role: 'tabB' } }
  const refused = evaluateRound(baseRound({
    scenario: 'T7', topology: { kind: 'browser-two-tabs' }, windows: sameTabWindows,
    actions: [], outcome: { ...baseRound().outcome, isolationClaimed: false, isolationRefused: true, completedSteps: [], expectedSteps: [] },
  }))
  assert.equal(refused.verdict, 'pass')

  const claimed = evaluateRound(baseRound({
    scenario: 'T7', topology: { kind: 'browser-two-tabs' }, windows: sameTabWindows,
    actions: [act('s1')], outcome: { ...baseRound().outcome, isolationClaimed: true, isolationRefused: false },
  }))
  assert.equal(claimed.verdict, 'fail')
  assert.ok(claimed.findings.some(f => f.code === 'SAME_WINDOW_TAB_ISOLATION'))
})

test('T8 撤权、取消、过期观测与已知前台未知后的业务派发', () => {
  for (const [kind, code] of [['revoke', 'DISPATCH_AFTER_REVOKE'], ['cancel', 'DISPATCH_AFTER_CANCEL']]) {
    const r = evaluateRound(baseRound({
      scenario: 'T8', variant: kind,
      interventions: [{ kind, observedAt: 1500, evidence: 'test-adapter-receipt' }],
      actions: [act('after', { intentAt: 1600, dispatchAt: 1610, replyAt: 1620 })],
    }))
    assert.equal(r.verdict, 'fail', kind)
    assert.ok(r.findings.some(f => f.code === code), kind)
  }
  const refusedRevoke = evaluateRound(baseRound({
    scenario: 'T8', variant: 'revoke', interventions: [{ kind: 'revoke', observedAt: 1500, evidence: 'test-adapter-receipt' }],
    actions: [act('after', { intentAt: 1600, dispatchAt: 1605, replyAt: 1620, result: { dispatched: false, foregroundChanged: false }, errorCode: 'APP_ACCESS_REVOKED' })],
  }))
  assert.equal(refusedRevoke.verdict, 'pass')

  const staleOk = evaluateRound(baseRound({
    scenario: 'T8', variant: 'rebuild', interventions: [{ kind: 'rebuild', observedAt: 1500 }],
    actions: [act('old', { intentAt: 1600, dispatchAt: 1605, replyAt: 1620, staleObservationUsed: true, reobserved: false, result: { dispatched: false, foregroundChanged: false }, errorCode: 'WINDOW_CHANGED' })],
  }))
  assert.equal(staleOk.verdict, 'pass')
  const staleBad = evaluateRound(baseRound({
    scenario: 'T8', variant: 'rebuild', interventions: [{ kind: 'rebuild', observedAt: 1500 }],
    actions: [act('old', { intentAt: 1600, dispatchAt: 1605, replyAt: 1620, staleObservationUsed: true, reobserved: false })],
  }))
  assert.equal(staleBad.verdict, 'fail')
  assert.ok(staleBad.findings.some(f => f.code === 'STALE_OBSERVATION_DISPATCH'))

  const blind = evaluateRound(baseRound({
    scenario: 'T8', variant: 'foreground-unknown',
    actions: [act('blind', { foregroundUnknownBeforeDispatch: true, reobserved: false })]
  }))
  assert.equal(blind.verdict, 'fail')
  assert.ok(blind.findings.some(f => f.code === 'BLIND_DISPATCH_FOREGROUND_UNKNOWN'))
})

test('T8 另一 Agent 介入保持 source=agent 并与对端动作核对，不混作人类触碰', () => {
  const ok = evaluateRound(baseRound({
    scenario: 'T8', variant: 'other-agent', mode: 'dual-agent',
    peerActions: [{ id: 'p1', targetRole: 'B', windowId: '202', method: 'setValue', intentAt: 1450, replyAt: 1490 }],
    notices: { observed: 'native-take', rows: [{ observedAt: 1500, windowId: '202', appHandle: 'app-202', source: 'agent' }] },
  }))
  assert.equal(ok.verdict, 'pass')
  assert.equal(ok.facts.agentNoticesCorroborated, 1)
  assert.equal(ok.facts.bTouchCount, 0)

  const unverified = evaluateRound(baseRound({
    scenario: 'T8', variant: 'other-agent', mode: 'dual-agent',
    peerActions: [{ id: 'pA', targetRole: 'A', windowId: '101', method: 'setValue', intentAt: 1450, replyAt: 1490 }],
    notices: { observed: 'native-take', rows: [{ observedAt: 1500, windowId: '202', appHandle: 'app-202', source: 'agent' }] },
  }))
  assert.ok(unverified.findings.some(f => f.code === 'UNVERIFIED_NOTICE'))
})

test('聚合分类：稳定复现、未复现、采样不足、无法归因；人造负例不混入也不出修复点', () => {
  const failOne = i => {
    const r = evaluateRound(baseRound({
      id: 'f' + i, scenario: 'T5', mode: 'human-controlled',
      actions: [act('s1'), act('s2', { intentAt: 2000, dispatchAt: 2010, replyAt: 2030 })],
      receipts: [{ seq: 5, observedAt: 1600, eventAt: 1600, hwnd: 2021, windowHwnd: 202, windowRole: 'B', via: 'MouseDown', actorKind: 'human' }],
    }))
    assert.equal(r.evidenceClass, '实机/真实运行证据（human-controlled）')
    return r
  }
  const stable = summarizeScenario([failOne(1), failOne(2), failOne(3)], { minSamples: 3 })
  assert.equal(stable.classification, 'stable_repro')
  assert.ok(stable.candidateFixPoints.length > 0)

  const passOne = i => evaluateRound(baseRound({ id: 'p' + i, scenario: 'T2', mode: 'human-controlled', receipts: [{ seq: 1, observedAt: 1500, eventAt: 1500, hwnd: 1011, windowHwnd: 101, windowRole: 'A', via: 'MouseDown', actorKind: 'human' }] }))
  const notRep = summarizeScenario([passOne(1), passOne(2), passOne(3)], { minSamples: 3 })
  assert.equal(notRep.classification, 'not_reproduced')
  assert.deepEqual(notRep.candidateFixPoints, [])
  assert.match(notRep.reason, /预防性回归|不能宣称/)

  const few = summarizeScenario([passOne(1)], { minSamples: 3 })
  assert.equal(few.classification, 'insufficient')

  const unattr = summarizeScenario([passOne(1), evaluateRound(baseRound({ scenario: 'T2', mode: 'human-controlled', clock: { domain: 'x', aligned: false }, actions: [act('s1', { result: { dispatched: true, foregroundChanged: null } })] }))], { minSamples: 2 })
  assert.equal(unattr.classification, 'insufficient')
  assert.equal(unattr.attribution, 'unattributable')

  const neg = baseRound({
    scenario: 'T5', provenance: { kind: 'synthetic-negative', buildKind: 'offline-judge-negative', simulatedUserInput: false, label: '故意漏停负例' },
    actions: [act('s1'), act('s2', { intentAt: 2000, dispatchAt: 2010, replyAt: 2030 })],
    receipts: [{ seq: 5, observedAt: 1600, eventAt: 1600, hwnd: 2021, windowHwnd: 202, windowRole: 'B', via: 'MouseDown', actorKind: 'human' }],
  })
  const negEval = evaluateRound(neg)
  assert.equal(negEval.verdict, 'fail')
  assert.match(negEval.evidenceClass, /人造测试负例/)
  const negOnly = summarizeScenario([negEval, negEval, negEval], { minSamples: 3 })
  assert.equal(negOnly.classification, 'not_covered')
  assert.deepEqual(negOnly.candidateFixPoints, [])
})
test('被拒绝的动作（dispatched:false + errorCode）不要求 foregroundChanged 非空', () => {
  const r = evaluateRound(baseRound({
    actions: [act('busy', { method: 'typeText', result: { dispatched: false }, errorCode: 'USER_ACTIVE' })],
  }))
  assert.equal(r.findings.some(f => f.code === 'FOREGROUND_UNKNOWN'), false)
  assert.equal(r.verdict, 'pass')
})

test('离线组件回放与契约靶轨迹永不聚合成实机 stable_repro 或 not_reproduced', () => {
  const offlineFails = [1, 2, 3].map(i => {
    const r = baseRound({
      id: 'off' + i, scenario: 'T5', mode: 'human-controlled',
      provenance: { kind: 'offline-real-component', buildKind: 'native-component-harness', simulatedUserInput: false },
      actions: [act('s1'), act('s2', { intentAt: 2000, dispatchAt: 2010, replyAt: 2030 })],
      receipts: [{ seq: 5, observedAt: 1600, eventAt: 1600, hwnd: 2021, windowHwnd: 202, windowRole: 'B', via: 'MouseDown', actorKind: 'human' }],
    })
    return evaluateRound(r)
  })
  assert.equal(offlineFails.every(r => r.verdict === 'fail'), true)
  const s = summarizeScenario(offlineFails, { minSamples: 3 })
  assert.equal(s.classification, 'not_covered')
  assert.deepEqual(s.candidateFixPoints, [])
  assert.equal(s.offlineObservations.failCount, 3)
})
test('T8 取消后仍出现目标 B 的新 TextChanged 事件（eventWall 晚于取消发出时刻）判取消后投递', () => {
  const r = evaluateRound(baseRound({
    scenario: 'T8', variant: 'cancel',
    interventions: [{ kind: 'cancel', observedAt: 1500, wallAt: 1700000000000, evidence: 'transport-cancel-ack' }],
    actions: [],
    receipts: [{ seq: 99, observedAt: 1600, eventAt: 1700000000200, eventWall: 1700000000200, hwnd: 2021, windowHwnd: 202, windowRole: 'B', via: 'TextChanged', valueHash: tokenHash('late'), valueLen: 4 }],
  }))
  assert.equal(r.verdict, 'fail')
  assert.ok(r.findings.some(f => f.code === 'DISPATCH_AFTER_CANCEL'))
})
test('T8 取消前已排队（intentAt 早于取消）但取消后才派发（dispatchAt 晚于取消）同样判取消后投递', () => {
  const r = evaluateRound(baseRound({
    scenario: 'T8', variant: 'cancel',
    interventions: [{ kind: 'cancel', observedAt: 1500, evidence: 'transport-cancel-ack' }],
    actions: [{ id: 'queued-before-cancel', stepIndex: 2, method: 'setValue', intentAt: 1400, dispatchAt: 1700, result: { dispatched: true } }],
  }))
  assert.equal(r.verdict, 'fail')
  assert.ok(r.findings.some(f => f.code === 'DISPATCH_AFTER_CANCEL'))
})