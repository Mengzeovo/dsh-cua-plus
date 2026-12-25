import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync, existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { parseLabRequest, executeLab, ALLOWED_BASELINES } from './lab.mjs'

const repoRoot = join(import.meta.dirname, '../../..')

test('lab.mjs 默认与显式 plan 只输出完整 T1–T8 计划，不触碰 VM/桌面/网络，executeEnabled=false', () => {
  const p = parseLabRequest([], { repoRoot, env: {} })
  assert.equal(p.command, 'plan')
  assert.equal(p.executeEnabled, false)
  assert.equal(p.willTouchVm, false)
  assert.equal(p.willTouchDesktop, false)
  assert.equal(p.willUseNetwork, false)
  assert.ok(p.plannedItems.some(i => i.variant === 'dialog-only'))
  assert.ok(p.plannedItems.some(i => i.topologyKind === 'same-app-sibling'))
  assert.ok(p.plannedItems.some(i => i.topologyKind === 'browser-two-windows'))
  for (const v of ['foreground-change', 'foreground-unknown']) assert.ok(p.plannedItems.some(i => i.variant === v))
  const r = spawnSync(process.execPath, [join(import.meta.dirname, 'lab.mjs'), 'plan', '--mode', 'human'], { encoding: 'utf8', timeout: 20000 })
  assert.equal(r.status, 0, r.stderr)
  const j = JSON.parse(r.stdout)
  assert.equal(j.command, 'plan')
  assert.equal(j.executeEnabled, false)
  assert.equal(j.willTouchVm, false)
})

test('parseLabRequest execute 与 executeLab 对已授权标签组合一律硬禁用拒绝', async () => {
  const outside = join(repoRoot, '..', 'd3-evidence-example')
  const full = ['execute', '--mode', 'human', '--ack-exclusive-lab', '--evidence-dir', outside, '--baseline', 'v022', '--ack-human-protocol', 'D3-HITL-01', '--human-participant', 'operator-A', '--ack-no-simulated-input']
  assert.throws(() => parseLabRequest(full, { repoRoot, env: {} }), /硬禁用|未安全接入/)
  assert.throws(() => parseLabRequest(full, { repoRoot, env: { DSH_CUA_ALLOW_INPUT: '1' } }), /硬禁用|未安全接入/)
  await assert.rejects(() => executeLab({ gatesPassed: true, command: 'execute' }), /硬禁用|未安全接入/)
  assert.equal(ALLOWED_BASELINES.v022, 'e417c971cffff76ce776121b6bb4977cb0375591')
  const r = spawnSync(process.execPath, [join(import.meta.dirname, 'lab.mjs'), 'execute', '--ack-exclusive-lab'], { encoding: 'utf8', timeout: 20000 })
  assert.equal(r.status, 2)
  assert.match(r.stderr, /硬禁用/)
})

test('lab.mjs 源码不含 VM 启动/构建/远端执行脚本且不启用系统输入；危险旧 guest 脚本已移除', () => {
  const src = readFileSync(join(import.meta.dirname, 'lab.mjs'), 'utf8')
  assert.ok(!src.includes('startJiggle'))
  assert.ok(!src.includes('vmrun'))
  assert.ok(!src.includes('spawnSync'))
  assert.ok(!src.includes('0' + '-CodeVault'))
  assert.ok(!src.includes('VMMachine'))
  assert.equal(existsSync(join(import.meta.dirname, 'guest.mjs')), false)
})
