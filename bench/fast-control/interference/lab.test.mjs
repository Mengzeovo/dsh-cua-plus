import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join, isAbsolute } from 'node:path'
import { parseLabRequest, ALLOWED_BASELINES, runtimeFiles } from './lab.mjs'
import { existsSync } from 'node:fs'

const repoRoot = join(import.meta.dirname, '../../..')

test('lab.mjs 默认 plan 只打印计划，明确不触碰 VM/桌面/网络，并以子进程验证退出 0', () => {
  const p = parseLabRequest([], { repoRoot, env: {} })
  assert.equal(p.command, 'plan')
  assert.equal(p.willTouchVm, false)
  assert.equal(p.willTouchDesktop, false)
  assert.equal(p.willUseNetwork, false)
  const r = spawnSync(process.execPath, [join(import.meta.dirname, 'lab.mjs'), 'plan', '--mode', 'human'], { encoding: 'utf8', timeout: 20000 })
  assert.equal(r.status, 0, r.stderr)
  const j = JSON.parse(r.stdout)
  assert.equal(j.command, 'plan')
  assert.equal(j.willTouchVm, false)
})

test('parseLabRequest execute 强制独占确认、外部证据目录、固定未修改基线与禁模拟输入', () => {
  const base = ['execute', '--ack-exclusive-lab', '--evidence-dir', join(repoRoot, '..', 'd3-evidence-outside')]
  assert.throws(() => parseLabRequest(['execute', '--evidence-dir', base[base.length - 1]], { repoRoot, env: {} }), /ack-exclusive-lab/)
  assert.throws(() => parseLabRequest(['execute', '--ack-exclusive-lab', '--evidence-dir', join(repoRoot, 'bench/tmp/ev')], { repoRoot, env: {} }), /evidence-dir 不得位于检出目录内/)
  assert.throws(() => parseLabRequest(['execute', '--ack-exclusive-lab'], { repoRoot, env: {} }), /evidence-dir/)
  assert.throws(() => parseLabRequest([...base, '--baseline', 'deadbeef'], { repoRoot, env: {} }), /baseline/)
  assert.throws(() => parseLabRequest(base, { repoRoot, env: { DSH_CUA_ALLOW_INPUT: '1' } }), /DSH_CUA_ALLOW_INPUT/)
  assert.throws(() => parseLabRequest([...base, '--allow-simulated-input'], { repoRoot, env: {} }), /未知参数/)
  const ok = parseLabRequest(base, { repoRoot, env: {} })
  assert.equal(ok.command, 'execute')
  assert.equal(ok.gatesPassed, true)
  assert.equal(ok.baselineCommit, ALLOWED_BASELINES.v022)
  assert.equal(ok.buildKind, 'baseline-unmodified')
})

test('human 模式额外强制人机试验方案编号、参与者标记与无人模拟输入确认', () => {
  const base = ['execute', '--mode', 'human', '--ack-exclusive-lab', '--evidence-dir', join(repoRoot, '..', 'd3-ev-human')]
  assert.throws(() => parseLabRequest(base, { repoRoot, env: {} }), /人机试验方案编号/)
  const full = [...base, '--ack-human-protocol', 'D3-HITL-01', '--human-participant', 'operator-A', '--ack-no-simulated-input']
  const ok = parseLabRequest(full, { repoRoot, env: {} })
  assert.equal(ok.humanAuthorization.protocolId, 'D3-HITL-01')
})

test('lab.mjs 与 guest.mjs 源码绝不启用系统输入环境变量或调用 startJiggle', () => {
  for (const f of ['lab.mjs', 'guest.mjs']) {
    const src = readFileSync(join(import.meta.dirname, f), 'utf8')
    assert.ok(!src.includes('startJiggle'), f + ' 禁止调用 startJiggle')
    assert.ok(!/DSH_CUA_ALLOW_INPUT\s*\]\s*=/.test(src), f + ' 禁止赋值 DSH_CUA_ALLOW_INPUT')
  }
})
test('runtimeFiles 打包清单在已安装 rc.4 桌面根目录全部存在（只读存在性核对）', () => {
  const root = process.env.DSH_INSTALL_ROOT || 'E:/DeepseekHarness'
  if (!existsSync(join(root, 'DeepSeek Harness.exe'))) return
  const files = runtimeFiles(root)
  assert.ok(files.length > 20)
  for (const f of files) assert.ok(existsSync(join(root, f)), '缺运行时文件 ' + f)
})

test('lab.mjs 源码不联网、不推送、不改用户日用配置', () => {
  const src = readFileSync(join(import.meta.dirname, 'lab.mjs'), 'utf8')
  assert.ok(!/git['"`,\s]+push/.test(src))
  assert.ok(!src.includes('git push'))
  assert.ok(!src.includes('Set-ItemProperty'))
})