import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Script } from 'node:vm'
import { buildCuaBatchCode, mapFixtureEvent, trackWindowIdentities, buildScenarioPlan, notCoveredEntry, assembleReport } from './guest-helpers.mjs'
import { evaluateRound } from './judge.mjs'

test('buildCuaBatchCode 生成语法有效且只走公开窗口方法的 cua_run_code 代码', () => {
  const plan = { steps: [
    { kind: 'read', label: 'r', role: 'B' },
    { kind: 'act', id: 'step1', role: 'B', method: 'setValue', control: { automationId: 'textB' }, value: 'D3-x' },
    { kind: 'pause', label: 'p', durationMs: 10 },
    { kind: 'act', id: 'step2', role: 'B', method: 'click', control: { automationId: 'submitB' } },
  ] }
  const code = buildCuaBatchCode(plan)
  new Script('(async () => {' + code + '})()', { filename: 'cua-batch.js' })
  assert.ok(code.includes('fx.win'))
  assert.ok(!/\.activate\(|\.show\(|useSystemInput\s*:\s*true/.test(code))
})

test('mapFixtureEvent 映射窗口归属与哈希回执，trackWindowIdentities 记录 HWND 与 ownerHwnd', () => {
  const wins = {}
  trackWindowIdentities(wins, { role: 'B', via: 'Shown', windowHwnd: 202, hwnd: 202, pid: 50 })
  trackWindowIdentities(wins, { role: 'dialogB', via: 'DialogShown', windowHwnd: 303, hwnd: 303, ownerHwnd: 202, pid: 50 })
  trackWindowIdentities(wins, { role: 'unrelatedPopup', via: 'UnrelatedShown', windowHwnd: 404, hwnd: 404, ownerHwnd: 0, pid: 50 })
  assert.equal(wins.B.windowId, '202')
  assert.equal(wins.dialogB.ownerHwnd, 202)
  assert.equal(wins.unrelatedPopup.ownerHwnd, 0)
  const r = mapFixtureEvent({ seq: 7, via: 'TextChanged', field: 'textB', role: 'B', hwnd: 2021, windowHwnd: 202, valueHash: '0123456789abcdef', valueLen: 9, value: 'len=9' }, 1234.5)
  assert.deepEqual([r.observedAt, r.windowRole, r.windowHwnd, r.hwnd, r.valueHash], [1234.5, 'B', 202, 2021, '0123456789abcdef'])
})

test('buildScenarioPlan 按模式拆出无人/双Agent/人机项，没有人机许可时 human 项标 not_covered 计划', () => {
  const items = buildScenarioPlan({ mode: 'human', humanLicense: false })
  assert.ok(items.length > 0)
  assert.ok(items.every(i => i.plannedCoverage === 'not_covered'))
  const auto = buildScenarioPlan({ mode: 'unattended', humanLicense: false })
  assert.ok(auto.some(i => i.scenarioId === 'T1' && i.plannedCoverage === 'controlled-window'))
  assert.ok(auto.some(i => i.scenarioId === 'T2' && i.plannedCoverage === 'not_covered'), '无人值守不得计划模拟 A 活动')
  assert.ok(auto.some(i => i.scenarioId === 'T1' && i.topologyKind === 'browser-two-windows' && i.plannedCoverage === 'controlled-window'), '无人值守应包含浏览器两个独立窗口对照')
})

test('notCoveredEntry 与 assembleReport 严格隔离未覆盖记录与已执行判据，不混出通过或未复现', () => {
  const nc = notCoveredEntry({ scenarioId: 'T2', variant: 'a-click', mode: 'unattended', reason: '无人值守不模拟输入' })
  assert.equal(nc.verdict, 'not-covered')
  const pass = evaluateRound({
    id: 'x', scenario: 'T1', variant: 'unattended', topology: { kind: 'cross-app-native' }, mode: 'unattended',
    provenance: { kind: 'real-run', buildKind: 'baseline-unmodified', simulatedUserInput: false },
    clock: { domain: 'driver-monotonic-ms', aligned: true }, windows: { B: { hwnd: 202, windowId: '202' }, A: { hwnd: 101, windowId: '101' } },
    runWindow: { startAt: 100, endAt: 500 }, actions: [], receipts: [], notices: { observed: 'not-observed-in-mcp', rows: [] },
    outcome: { status: 'completed', completedSteps: ['step1', 'step2'], expectedSteps: ['step1', 'step2'] },
  })
  const rep = assembleReport({ executed: [pass], notCovered: [nc], minSamples: 3 })
  assert.equal(rep.notCovered.length, 1)
  assert.equal(rep.executedCount, 1)
  assert.ok(rep.groups.every(g => g.summary.classification !== 'not_reproduced' || g.summary.counts.total >= 3))
  assert.ok(rep.groups.every(g => g.summary.candidateFixPoints.length === 0 || g.summary.classification === 'stable_repro'))
})