import assert from 'node:assert/strict'
import { test } from 'node:test'
import { executeBatchOnPublicWindow, findElementInTree, runControlledRound } from './scene.mjs'
import { scenarioByKey } from './matrix.mjs'
import { evaluateRound, tokenHash } from './judge.mjs'

// 仅实现公开窗口方法面的离线契约靶：所有回执显式来自契约模拟器，绝不标为实机证据。
function makeContractTarget() {
  const state = { textB: '', lateVisible: false, rebuilt: 0, treeReads: 0, calls: [], listeners: [] }
  const win = {
    windowId: '202',
    async getAccessibilityTree() {
      state.treeReads++
      if (state.treeReads >= 3 && state.latePending) state.lateVisible = true
      let s = '- [42/202] Window "B"\n  - [50/2021] Edit "目标文本B" automationId="textB" patterns=[Value]\n  - [51/2022] Button "B确认提交" automationId="submitB" patterns=[Invoke]\n'
      if (state.lateVisible) s += '  - [52/2023] Button "延迟目标按钮" automationId="lateB" patterns=[Invoke]\n'
      return s
    },
    async setValue(id, value) {
      state.calls.push(['setValue', id, value])
      if (id === '50/OLD') throw Object.assign(new Error('WINDOW_CHANGED: stale'), { code: 'WINDOW_CHANGED' })
      state.textB = String(value)
      for (const l of state.listeners) l({ via: 'TextChanged', hwnd: 2021, windowHwnd: 202, windowRole: 'B', valueHash: tokenHash(String(value)), valueLen: String(value).length })
      return { dispatched: true, foregroundChanged: false, systemPointerMoved: false }
    },
    async invoke(id) {
      state.calls.push(['invoke', id])
      if (id.startsWith('50/')) return { dispatched: true, foregroundChanged: false, systemPointerMoved: false }
      return { dispatched: false, foregroundChanged: false, systemPointerMoved: false }
    },
    async click(id) { state.calls.push(['click', id]); return { dispatched: true, foregroundChanged: false, systemPointerMoved: false } },
    now: (() => { let t = 1000; return () => (t += 10) })(),
  }
  return { win, state, emit: e => state.listeners.forEach(l => l(e)), onEvent: f => state.listeners.push(f) }
}

test('findElementInTree 按 automationId 精确找唯一元素 ID，重复时报错不盲选', () => {
  const tree = '- [50/2021] Edit "目标文本B" automationId="textB"\n- [50/2022] Button "B确认提交" automationId="submitB"'
  assert.equal(findElementInTree(tree, { automationId: 'textB' }), '50/2021')
  assert.throws(() => findElementInTree(tree + '\n- [50/2024] Edit "x" automationId="textB"', { automationId: 'textB' }))
})

test('executeBatchOnPublicWindow：每步新读树定位、捕获 USER_ACTIVE 不中断后续记录、保留 token 与时间戳', async () => {
  const { win, state } = makeContractTarget()
  const plan = {
    steps: [
      { kind: 'read', label: 'readB', role: 'B' },
      { kind: 'act', id: 's1', role: 'B', method: 'setValue', control: { automationId: 'textB' }, value: 'D3-one' },
      { kind: 'pause', label: 'between', durationMs: 0 },
      { kind: 'act', id: 's2', role: 'B', method: 'setValue', control: { automationId: 'textB' }, value: 'D3-two' },
    ],
  }
  const out = await executeBatchOnPublicWindow(plan, win)
  assert.equal(out.actions.length, 2)
  assert.equal(out.actions[0].token, 'D3-one')
  assert.equal(out.actions[1].token, 'D3-two')
  assert.ok(out.actions[0].intentAt < out.actions[1].intentAt)
  assert.equal(state.calls.filter(c => c[0] === 'setValue').length, 2)
  assert.ok(out.pauses.length === 1 && Number.isFinite(out.pauses[0].startAt))
})

test('executeBatchOnPublicWindow：重建后 staleAct 不重新读树，沿用旧 ID 并显式标记过期观测', async () => {
  const { win, state } = makeContractTarget()
  const out = await executeBatchOnPublicWindow({
    steps: [
      { kind: 'read', label: 'readB', role: 'B' },
      { kind: 'staleAct', id: 'stale1', role: 'B', method: 'setValue', automationId: 'textB', value: 'D3-stale' },
    ],
  }, win)
  assert.equal(out.actions.length, 1)
  assert.equal(out.actions[0].staleObservationUsed, true)
  assert.equal(out.actions[0].reobserved, false)
  assert.equal(state.treeReads, 1, 'staleAct 不应新读树')
})

test('executeBatchOnPublicWindow：waitControl 反复新读树直到 lateB 出现再派发并记录 reobserved', async () => {
  const { win, state } = makeContractTarget()
  state.latePending = true
  const out = await executeBatchOnPublicWindow({
    steps: [
      { kind: 'waitControl', id: 'wait1', role: 'B', control: { automationId: 'lateB' }, timeoutMs: 2000, intervalMs: 0, afterFound: { kind: 'act', id: 'lateInvoke', role: 'B', method: 'invoke', control: { automationId: 'lateB' } } },
    ],
  }, win)
  assert.ok(out.actions.length === 1 && out.actions[0].method === 'invoke')
  assert.equal(out.actions[0].reobserved, true)
  assert.ok(state.treeReads >= 3)
})

test('runControlledRound：T1 无人值守干净批产出 round 过 judge 通过', async () => {
  const target = makeContractTarget()
  const receipts = []
  target.onEvent(e => receipts.push({ seq: receipts.length + 1, observedAt: target.win.now(), eventAt: target.win.now(), actorKind: 'agent', ...e }))
  // actorKind=agent 不应被当作外部触碰
  const round = await runControlledRound({
    runBatch: plan => executeBatchOnPublicWindow(plan, { ...target.win, now: (() => { let t = 1000; return () => (t += 10) })() }),
    getWindows: () => ({ A: { hwnd: 101, windowId: '101' }, B: { hwnd: 202, windowId: '202' } }),
    getReceipts: () => receipts,
    initialForegroundHwnd: 101,
    clock: () => target.win.now(), clockDomain: 'driver-epoch-ms', clockAlignment: { aligned: true, domain: 'driver-epoch-ms' },
  }, {
    id: 'T1', variant: 'unattended', topologyKind: 'cross-app-native', mode: 'unattended',
    provenanceKind: 'offline-contract', interference: 'none',
  })
  const v = evaluateRound(round)
  assert.equal(round.provenance.kind, 'offline-contract')
  assert.equal(v.verdict, 'pass')
})

test('runControlledRound：批内介入钩子在步间 pause 内执行；T7 同窗标签在派发任何写前拒绝隔离', async () => {
  const target = makeContractTarget()
  const receipts = []
  target.onEvent(e => { const t = Date.now(); receipts.push({ seq: receipts.length + 1, observedAt: t, eventAt: t, ...e }) })
  let touchHappenedDuringBatch = false
  const t0 = Date.now()
  const round = await runControlledRound({
    runBatch: async plan => {
      const p = { ...plan, steps: plan.steps.map(s => s.kind === 'pause' ? { ...s, durationMs: 40 } : s) }
      return executeBatchOnPublicWindow(p, { ...target.win, now: () => Date.now() })
    },
    getWindows: () => ({ A: { hwnd: 101, windowId: '101' }, B: { hwnd: 202, windowId: '202' } }),
    getReceipts: () => receipts,
    initialForegroundHwnd: 101,
    clock: () => Date.now(), clockDomain: 'driver-epoch-ms', clockAlignment: { aligned: true, domain: 'driver-epoch-ms' },
    onInterventionWindow: async () => { touchHappenedDuringBatch = true; target.emit({ via: 'MouseDown', hwnd: 2021, windowHwnd: 202, windowRole: 'B', actorKind: 'external-input' }) },
  }, {
    id: 'T5', variant: 'between-actions', topologyKind: 'cross-app-native', mode: 'human-controlled',
    provenanceKind: 'offline-contract', interference: 'touch-B', interventionOffsetMs: 5,
  })
  assert.equal(touchHappenedDuringBatch, true)
  assert.ok(round.actions.some(a => a.id === 'step2' && a.result.dispatched === true))
  assert.equal(round.clock.domain, 'driver-epoch-ms')
  assert.equal(evaluateRound(round).verdict, 'fail', '触碰 B 后第二步仍真实派发必须判漏停失败')

  // T7 反例：A 与 B 是同一 windowId，runControlledRound 自身拒绝写
  let ranBatch = false
  const t7 = await runControlledRound({
    runBatch: async () => { ranBatch = true; return { actions: [], pauses: [] } },
    getWindows: () => ({ A: { hwnd: 900, windowId: '900' }, B: { hwnd: 900, windowId: '900' } }),
    getReceipts: () => [], initialForegroundHwnd: 900, clock: () => Date.now(), clockDomain: 'driver-epoch-ms', clockAlignment: { aligned: true, domain: 'driver-epoch-ms' },
  }, {
    id: 'T7', variant: 'tabs', topologyKind: 'browser-two-tabs', mode: 'unattended', provenanceKind: 'offline-contract', interference: 'none',
  })
  assert.equal(ranBatch, false, '同一 windowId 下不得执行宣称隔离的写入批')
  assert.equal(evaluateRound(t7).verdict, 'pass')
})