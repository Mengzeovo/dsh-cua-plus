import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SCENARIOS, TOPOLOGIES, scenarioByKey, topologyById } from './matrix.mjs'

test('T1–T8 场景目录齐全且三种运行模式语义分开', () => {
  for (const t of ['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8']) {
    assert.ok(SCENARIOS.some(s => s.id === t), '缺少 ' + t)
  }
  const t6 = SCENARIOS.filter(s => s.id === 'T6').map(s => s.variant)
  assert.deepEqual([...new Set(t6)].sort(), ['dialog-only', 'dialog-touch', 'unrelated-popup'])
  for (const v of ['revoke', 'cancel', 'disconnect', 'rebuild', 'foreground-change', 'foreground-unknown', 'stale-observation', 'input-busy', 'other-agent']) {
    assert.ok(SCENARIOS.some(s => s.id === 'T8' && s.variant === v), 'T8 缺少变体 ' + v)
  }
  assert.ok(SCENARIOS.every(s => ['unattended', 'dual-agent', 'human-controlled'].includes(s.mode) || s.mode === 'any'))
  const revoke = scenarioByKey('T8', 'revoke')
  assert.equal(revoke.coveredAtControlledWindowSeam, false, '应用撤权属宿主层，cua-mcp 受控窗口接缝不得冒充覆盖')
  assert.equal(scenarioByKey('T7', 'tabs').isolationClaimAllowed, false)
})

test('拓扑目录覆盖不同应用、同应用独立窗口、浏览器独立窗口、同窗标签与归属/无关弹窗关系', () => {
  for (const id of ['cross-app-native', 'same-app-sibling', 'browser-two-windows', 'browser-two-tabs']) {
    assert.ok(topologyById(id), '缺少拓扑 ' + id)
  }
  assert.equal(topologyById('browser-two-tabs').sameWindowId, true)
  assert.equal(topologyById('browser-two-windows').sameWindowId, false)
  assert.equal(topologyById('cross-app-native').sameApp, false)
  assert.ok(SCENARIOS.some(s => s.id === 'T6' && s.variant === 'unrelated-popup'))
  assert.ok(Object.keys(TOPOLOGIES).length >= 4)
})