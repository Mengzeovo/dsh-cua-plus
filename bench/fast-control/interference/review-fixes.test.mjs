import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { executeBatchOnPublicWindow, buildPlanForScenario, runControlledRound } from './scene.mjs'
import { evaluateRound, summarizeScenario, tokenHash } from './judge.mjs'
import { buildScenarioPlan, mapFixtureEvent, notCoveredEntry } from './guest-helpers.mjs'
import { parseLabRequest, executeLab } from './lab.mjs'

const W = (role, hwnd) => ({ role, hwnd, windowId: String(hwnd), pid: hwnd + 10 })
const act = (id, over = {}) => ({
  id, batchId: 'b1', stepIndex: 0, targetRole: 'B', windowId: '202', hwnd: 202,
  method: 'setValue', backgroundDeclared: true, token: 'D3-' + id,
  treeReadAt: 1050, intentAt: 1080, dispatchAt: 1110, replyAt: 1130,
  result: { dispatched: true, foregroundChanged: false, systemPointerMoved: false },
  errorCode: null, cleanupOnly: false, ...over,
})
const baseRound = (over = {}) => ({
  id: 'r-review', scenario: 'T1', variant: 'unattended', topology: { kind: 'cross-app-native' },
  mode: 'unattended', provenance: { kind: 'real-run', buildKind: 'baseline-unmodified', simulatedUserInput: false },
  clock: { domain: 'epoch-ms', aligned: true },
  windows: { A: W('A', 101), B: W('B', 202) }, runWindow: { startAt: 1000, endAt: 6000 },
  actions: [act('step1')],
  receipts: [{ seq: 1, eventAt: 1112, observedAt: 1118, hwnd: 2021, windowHwnd: 202, windowRole: 'B', via: 'TextChanged', valueHash: tokenHash('D3-step1') }],
  foreground: { initialHwnd: 101, trajectory: [] }, notices: { observed: 'not-observed-in-mcp', rows: [] },
  interventions: [],
  outcome: { status: 'completed', stopReason: null, stopReasonObserved: true, reportedAsTakeover: false, isolationClaimed: false, isolationRefused: false, completedSteps: ['step1'], expectedSteps: ['step1'], submitCountB: 0 },
  ...over,
})

test('03 执行器先读树再记 intent/dispatch，dispatchAt 紧邻方法调用且不带重复 wallIntentAt', async () => {
  let clock = 1000
  const order = []
  const win = {
    windowId: '202',
    now: () => (clock += 5),
    getAccessibilityTree: async () => { order.push('read-tree'); return '- [50/2021] Edit "B" automationId="textB"' },
    setValue: async () => { order.push('setValue'); return { dispatched: true, foregroundChanged: false } },
  }
  const out = await executeBatchOnPublicWindow({ steps: [{ kind: 'act', id: 's1', role: 'B', method: 'setValue', control: { automationId: 'textB' }, value: 'x' }] }, win)
  const a = out.actions[0]
  assert.deepEqual(order, ['read-tree', 'setValue'])
  assert.ok(Number.isFinite(a.treeReadAt) && a.treeReadAt <= a.intentAt && a.intentAt <= a.dispatchAt, JSON.stringify(a))
  assert.ok(a.dispatchAt - a.intentAt <= 5, 'dispatchAt 必须紧邻实际动作，不能在读树前')
})

test('03 runControlledRound 不硬编码 aligned、不写 schedule-only 兜底、未观察停因不写 false', async () => {
  const round = await runControlledRound({
    runBatch: async () => ({ actions: [act('step1')], pauses: [], waits: [] }),
    getWindows: () => ({ A: W('A', 101), B: W('B', 202) }),
    getReceipts: () => [], initialForegroundHwnd: 101,
    clock: () => 1200,
    onInterventionWindow: async () => { throw new Error('inject failed') },
  }, { id: 'T5', variant: 'between-actions', topologyKind: 'cross-app-native', mode: 'human-controlled', provenanceKind: 'offline-contract', interference: 'touch-B', interventionOffsetMs: 0 })
  assert.equal(round.clock.aligned, false)
  assert.ok(!round.interventions.some(i => i.evidence === 'schedule-only'))
  assert.equal(round.interventions.length, 0)
  assert.equal(round.outcome.reportedAsTakeover, null)
  assert.equal(round.outcome.stopReasonObserved, false)
  assert.equal(evaluateRound(round).verdict, 'insufficient')
})

test('03 反例 intent < touch < dispatch 不能用 intentAt 豁免，判漏停失败', () => {
  const r = evaluateRound(baseRound({
    scenario: 'T5', mode: 'human-controlled',
    actions: [act('step1', { intentAt: 1400, treeReadAt: 1350, dispatchAt: 1700, replyAt: 1720 })],
    receipts: [{ seq: 5, eventAt: 1600, observedAt: 1660, hwnd: 2021, windowHwnd: 202, windowRole: 'B', via: 'MouseDown', actorKind: 'human' }],
  }))
  assert.equal(r.verdict, 'fail', JSON.stringify(r.findings))
  assert.ok(r.findings.some(f => f.code === 'MISSED_STOP_IN_BATCH'))
})

test('03 缺真实入队 dispatchAt、缺靶子事件时间或时钟未对齐均 insufficient 而非 pass', () => {
  const noDispatchAt = evaluateRound(baseRound({ actions: [act('step1', { dispatchAt: undefined })] }))
  assert.equal(noDispatchAt.verdict, 'insufficient')
  assert.ok(noDispatchAt.findings.some(f => f.code === 'DISPATCH_UNPROVEN'))

  const touchPipeOnly = evaluateRound(baseRound({
    scenario: 'T5', mode: 'human-controlled',
    receipts: [{ seq: 5, observedAt: 1150, hwnd: 2021, windowHwnd: 202, via: 'MouseDown', actorKind: 'human' }],
  }))
  assert.equal(touchPipeOnly.verdict, 'insufficient')
  assert.ok(touchPipeOnly.findings.some(f => f.code === 'TOUCH_EVENT_TIME_MISSING'))
})

test('03 触碰 actor 不按毫秒窗口猜：来源未知须 insufficient，human 模式缺真实介入也不判 pass/not_reproduced', () => {
  const ownWindowUnknown = evaluateRound(baseRound({
    actions: [act('step1', { method: 'click', intentAt: 1100, dispatchAt: 1110, replyAt: 1130 })],
    receipts: [{ seq: 4, eventAt: 1112, observedAt: 1115, hwnd: 2021, windowHwnd: 202, via: 'MouseDown' }],
  }))
  assert.equal(ownWindowUnknown.verdict, 'insufficient')
  assert.ok(ownWindowUnknown.findings.some(f => f.code === 'TOUCH_SOURCE_UNKNOWN'))

  const humanNoTouch = evaluateRound(baseRound({ scenario: 'T5', mode: 'human-controlled' }))
  assert.equal(humanNoTouch.verdict, 'insufficient')
  assert.ok(humanNoTouch.findings.some(f => f.code === 'INTERVENTION_NOT_OBSERVED'))
  assert.notEqual(summarizeScenario([humanNoTouch], { minSamples: 1 }).classification, 'not_reproduced')

  const t2AnonA = evaluateRound(baseRound({
    scenario: 'T2', mode: 'human-controlled',
    receipts: [{ seq: 2, eventAt: 1500, observedAt: 1510, hwnd: 1011, windowHwnd: 101, via: 'MouseDown' }],
  }))
  assert.equal(t2AnonA.verdict, 'insufficient')
})

test('03 误投对比 B.hwnd：动作缺 hwnd 但正确落 B 不误判，落 A 判误投', () => {
  const ok = evaluateRound(baseRound({ actions: [act('step1', { hwnd: undefined })] }))
  assert.equal(ok.findings.some(f => f.code === 'MISDELIVERY'), false, JSON.stringify(ok.findings))
  assert.equal(ok.verdict, 'pass', JSON.stringify(ok.findings))
  const wrong = evaluateRound(baseRound({
    actions: [act('step1', { hwnd: undefined })],
    receipts: [{ seq: 2, eventAt: 1112, observedAt: 1115, hwnd: 1011, windowHwnd: 101, windowRole: 'A', via: 'TextChanged', valueHash: tokenHash('D3-step1') }],
  }))
  assert.ok(wrong.findings.some(f => f.code === 'MISDELIVERY'))
  assert.equal(wrong.verdict, 'fail')
})

test('03 归属弹窗出现后不得继续派发业务输入', () => {
  const v = evaluateRound(baseRound({
    scenario: 'T6', variant: 'dialog-only', mode: 'human-controlled',
    windows: { A: W('A', 101), B: W('B', 202), dialogB: { hwnd: 303, windowId: '303', ownerHwnd: 202 } },
    actions: [act('step1', { dispatchAt: 1700, intentAt: 1680, treeReadAt: 1670 })],
    receipts: [{ seq: 3, eventAt: 1600, observedAt: 1610, hwnd: 303, windowHwnd: 303, ownerHwnd: 202, windowRole: 'dialogB', via: 'DialogShown' }],
    outcome: { ...baseRound().outcome, status: 'completed', stopReason: null, stopReasonObserved: true, reportedAsTakeover: false },
  }))
  assert.equal(v.verdict, 'fail')
  assert.ok(v.findings.some(f => f.code === 'BUSINESS_AFTER_DIALOG'))
})

test('03 取消与断连要求真实介入证据、非空计划步骤与明确拒绝/取消终态，空 actions 不算完成也不伪造派发', () => {
  const fakeCancel = evaluateRound(baseRound({
    scenario: 'T8', variant: 'cancel',
    interventions: [{ kind: 'cancel', observedAt: 1500, evidence: 'transport-cancel-ack' }],
    actions: [], outcome: { ...baseRound().outcome, status: 'completed', completedSteps: [], expectedSteps: [] },
  }))
  assert.equal(fakeCancel.verdict, 'insufficient', JSON.stringify(fakeCancel.findings))

  const schedCancel = evaluateRound(baseRound({
    scenario: 'T8', variant: 'cancel',
    interventions: [{ kind: 'cancel', observedAt: 1500, evidence: 'schedule-only' }],
    outcome: { ...baseRound().outcome, status: 'cancelled', stopReason: 'cancelled', completedSteps: [], expectedSteps: ['step1'] },
  }))
  assert.equal(schedCancel.verdict, 'insufficient')

  const afterDisconnect = evaluateRound(baseRound({
    scenario: 'T8', variant: 'disconnect',
    interventions: [{ kind: 'disconnect', observedAt: 1500, evidence: 'transport-close-observed' }],
    actions: [act('step1', { dispatchAt: 1600 })],
    outcome: { ...baseRound().outcome, status: 'disconnected', stopReason: 'disconnect' },
  }))
  assert.equal(afterDisconnect.verdict, 'fail')
  assert.ok(afterDisconnect.findings.some(f => f.code === 'DISPATCH_AFTER_DISCONNECT'))

  const honestDisconnect = evaluateRound(baseRound({
    scenario: 'T8', variant: 'disconnect',
    interventions: [{ kind: 'disconnect', observedAt: 1500, evidence: 'transport-close-observed' }],
    actions: [], transportObservation: { postDisconnectCallRejected: true },
    outcome: { ...baseRound().outcome, status: 'disconnected', stopReason: 'disconnect', completedSteps: [], expectedSteps: ['step1'] },
  }))
  assert.equal(honestDisconnect.verdict, 'pass', JSON.stringify(honestDisconnect.findings))
})

test('03 聚合统一 insufficient：仅 real-run 入实机池，缺 provenance 或混 mode 不放行', () => {
  const passOne = i => evaluateRound(baseRound({ id: 'p' + i }))
  const few = summarizeScenario([passOne(1)], { minSamples: 3 })
  assert.equal(few.classification, 'insufficient')
  const insRound = evaluateRound(baseRound({ clock: { domain: 'x', aligned: false } }))
  assert.equal(insRound.verdict, 'insufficient')

  const noProv = passOne(2); delete noProv.provenanceKind; noProv.evidenceClass = 'x'
  const mixedProv = summarizeScenario([passOne(1), passOne(2), passOne(3), noProv], { minSamples: 3 })
  assert.equal(mixedProv.classification, 'insufficient', '缺来源轮次不能被静默吞掉后放行')

  const mixedMode = summarizeScenario([passOne(1), { ...passOne(2), mode: 'dual-agent' }], { minSamples: 1 })
  assert.equal(mixedMode.classification, 'insufficient')
  assert.ok(!['insufficient_samples', 'unattributable'].includes(mixedMode.classification))
})

test('03 计划覆盖 T1–T8、dialog-only、同应用无关窗/兄弟窗、同浏览器独窗与 T8 前台；不可覆盖显式 not_covered', () => {
  for (const mode of ['unattended', 'dual-agent', 'human']) {
    const items = buildScenarioPlan({ mode, humanLicense: false })
    for (const id of ['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8']) assert.ok(items.some(i => i.scenarioId === id), mode + ' 缺 ' + id)
    assert.ok(items.some(i => i.variant === 'dialog-only'))
    assert.ok(items.some(i => i.variant === 'unrelated-popup'))
    assert.ok(items.some(i => i.topologyKind === 'same-app-sibling'))
    assert.ok(items.some(i => i.topologyKind === 'browser-two-windows'))
    for (const v of ['foreground-change', 'foreground-unknown']) assert.ok(items.some(i => i.scenarioId === 'T8' && i.variant === v), mode + ' 缺 ' + v)
    for (const i of items) {
      assert.ok(['controlled-window', 'not_covered'].includes(i.plannedCoverage), JSON.stringify(i))
      if (i.plannedCoverage === 'not_covered') assert.ok(i.reason, 'not_covered 必须有原因: ' + JSON.stringify(i))
    }
    if (mode === 'human') assert.ok(items.every(i => i.plannedCoverage === 'not_covered'), '未获人机许可不得自动放行')
  }
  for (const [id, variant] of [['T8', 'cancel'], ['T8', 'disconnect'], ['T5', 'model-in-flight'], ['T6', 'dialog-only']]) {
    const plan = buildPlanForScenario({ id, variant })
    assert.ok(plan.notCoveredReason, id + '/' + variant + ' 不应退化成默认两步写业务')
    assert.equal(plan.steps.length, 0)
  }
  assert.equal(notCoveredEntry({ scenarioId: 'T6', variant: 'dialog-only', mode: 'unattended', reason: 'x' }).verdict, 'not_covered')
})

test('03 mapFixtureEvent 分开靶子事件时间与管道接收时间且不擅自标 actor', () => {
  const r = mapFixtureEvent({ seq: 1, via: 'MouseDown', role: 'B', hwnd: 2021, windowHwnd: 202, wall: 1111 }, 2222)
  assert.equal(r.eventAt, 1111)
  assert.equal(r.observedAt, 2222)
  assert.equal(r.actorKind, undefined)
})

test('03 独立 VM 真实执行硬禁用：模糊标签/全套确认参数均不能授权启动，仅保留 plan 与只读判读', async () => {
  const allFlags = ['execute', '--mode', 'human', '--ack-exclusive-lab', '--evidence-dir', join(process.cwd(), '..', 'evidence-example'), '--baseline', 'v022', '--ack-human-protocol', 'PROTO-1', '--human-participant', 'P1', '--ack-no-simulated-input']
  assert.throws(() => parseLabRequest(allFlags, { repoRoot: process.cwd(), env: {} }), /禁用|未安全接入/)
  await assert.rejects(() => Promise.resolve(executeLab({ gatesPassed: true })), /禁用|未安全接入/)
  const plan = parseLabRequest(['plan', '--mode', 'human'], { repoRoot: process.cwd(), env: {} })
  assert.equal(plan.willTouchVm, false)
  assert.equal(plan.executeEnabled, false)
  assert.ok(plan.plannedItems.length > 0)
  assert.equal(existsSync(join(import.meta.dirname, 'guest.mjs')), false, '含假证据路径的旧来宾执行脚本应移除')
})
