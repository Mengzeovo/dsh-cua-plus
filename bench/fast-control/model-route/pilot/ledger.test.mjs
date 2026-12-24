import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { openPilotLedger } from '../../../../fast-control/model-route/pilot/ledger.mjs'

const MODULE_URL = pathToFileURL(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../fast-control/model-route/pilot/ledger.mjs')).href
const ROUTES = ['huoshan/deepseek-v4.1-flash-1214', 'kimi-coding/k3.2-flash']
function tempDir(t) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pilot-ledger-test-'))
  t.after(() => { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} })
  return d
}
function openOpts(dir, over = {}) {
  return { ledgerDir: dir, permitId: '2026-12-24-consent-A', budgetCapMicro: 5_000_000, routeKeys: ROUTES, maxPerRoute: 3, maxTotalCalls: 6, ...over }
}

test('L1 账本创建、原子持久化与重开后保留次数和费用承诺', (t) => {
  const dir = tempDir(t)
  const l = openPilotLedger(openOpts(dir))
  assert.equal(l.totalAdmitted(), 0)
  l.reserveStep({ stepId: 's1', routeKey: ROUTES[0], worstCaseCostMicro: 1200, atMs: Date.now() })
  l.settleStep({ stepId: 's1', outcome: 'failed', code: 'MODEL_PROVIDER_ERROR', maybeBilled: true, usage: null, durationMs: 12, atMs: Date.now() })
  assert.equal(l.routeCounts()[ROUTES[0]], 1)
  assert.equal(l.totalAdmitted(), 1)
  assert.equal(l.reservedCostMicro(), 1200, '失败后最坏费用承诺不退还')
  assert.equal(l.getStep('s1').maybeBilled, true)
  l.close()
  const l2 = openPilotLedger(openOpts(dir))
  assert.equal(l2.totalAdmitted(), 1)
  assert.equal(l2.routeCounts()[ROUTES[0]], 1)
  assert.equal(l2.getStep('s1').state, 'settled')
  assert.throws(() => l2.reserveStep({ stepId: 's1', routeKey: ROUTES[0], worstCaseCostMicro: 100, atMs: Date.now() }), (e) => e.code === 'REPLAY_REJECTED')
  l2.close()
})

test('L2 每条路线 3 次、合计 6 次与预算封顶硬上限，不可通过重开提高预算', (t) => {
  const dir = tempDir(t)
  const l = openPilotLedger(openOpts(dir, { budgetCapMicro: 1000 }))
  for (let i = 0; i < 3; i++) l.reserveStep({ stepId: `a${i}`, routeKey: ROUTES[0], worstCaseCostMicro: 100, atMs: Date.now() })
  assert.throws(() => l.reserveStep({ stepId: 'a3', routeKey: ROUTES[0], worstCaseCostMicro: 100, atMs: Date.now() }), (e) => e.code === 'ROUTE_CALL_CAP')
  assert.throws(() => l.reserveStep({ stepId: 'b0', routeKey: ROUTES[1], worstCaseCostMicro: 800, atMs: Date.now() }), (e) => e.code === 'BUDGET_CAP_EXCEEDED')
  l.reserveStep({ stepId: 'b0', routeKey: ROUTES[1], worstCaseCostMicro: 700, atMs: Date.now() })
  assert.equal(l.reservedCostMicro(), 1000)
  l.close()
  assert.throws(() => openPilotLedger(openOpts(dir, { budgetCapMicro: 2000 })), (e) => e.code === 'LEDGER_BUDGET_CAP_INCREASE')
  const l2 = openPilotLedger(openOpts(dir, { budgetCapMicro: 500 }))
  assert.throws(() => l2.reserveStep({ stepId: 'b1', routeKey: ROUTES[1], worstCaseCostMicro: 1, atMs: Date.now() }), (e) => e.code === 'BUDGET_CAP_EXCEEDED')
  l2.close()
})

test('L3 单实例独占锁：同进程与另一真实子进程重入均被拒且绝不偷锁', async (t) => {
  const dir = tempDir(t)
  const l = openPilotLedger(openOpts(dir))
  assert.throws(() => openPilotLedger(openOpts(dir)), (e) => e.code === 'LEDGER_LOCKED')
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `import { openPilotLedger } from ${JSON.stringify(MODULE_URL)}; try { const l = openPilotLedger(${JSON.stringify(openOpts(dir))}); l.close(); console.log('OPENED'); } catch (e) { console.log('ERR:' + e.code); }`], { encoding: 'utf8', timeout: 15000 })
  assert.equal(child.status, 0, child.stderr)
  assert.match(child.stdout, /ERR:LEDGER_LOCKED/)
  l.close()
  const after = openPilotLedger(openOpts(dir))
  after.close()
})

test('L4 进程崩溃遗留 reserved 与陈旧锁：锁不自动清除，人工核实清锁后对账为可能已计费且永不补发', (t) => {
  const dir = tempDir(t)
  const code = `import { openPilotLedger } from ${JSON.stringify(MODULE_URL)}; const l = openPilotLedger(${JSON.stringify(openOpts(dir))}); l.reserveStep({ stepId: 'crash-step', routeKey: ${JSON.stringify(ROUTES[0])}, worstCaseCostMicro: 333, atMs: Date.now() }); console.log('RESERVED'); process.exit(1);`
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 15000 })
  assert.equal(child.status, 1)
  assert.match(child.stdout, /RESERVED/)
  assert.throws(() => openPilotLedger(openOpts(dir)), (e) => e.code === 'LEDGER_LOCKED', '陈旧锁必须 fail-closed，不能自动偷锁')
  fs.rmSync(path.join(dir, '.pilot-lock'), { recursive: true, force: true })
  const l = openPilotLedger(openOpts(dir))
  const rec = l.getStep('crash-step')
  assert.equal(rec.state, 'interrupted')
  assert.equal(rec.maybeBilled, true)
  assert.equal(rec.code, 'INTERRUPTED_MAYBE_BILLED')
  assert.equal(l.routeCounts()[ROUTES[0]], 1)
  assert.equal(l.reservedCostMicro(), 333)
  assert.throws(() => l.reserveStep({ stepId: 'crash-step', routeKey: ROUTES[0], worstCaseCostMicro: 1, atMs: Date.now() }), (e) => e.code === 'REPLAY_REJECTED')
  l.close()
})

test('L5 篡改账本内容或许可/预算字段即拒绝打开，不覆盖原文件', (t) => {
  const dir = tempDir(t)
  const l = openPilotLedger(openOpts(dir))
  l.reserveStep({ stepId: 's1', routeKey: ROUTES[0], worstCaseCostMicro: 500, atMs: Date.now() })
  l.close()
  const file = path.join(dir, 'ledger.json')
  const orig = fs.readFileSync(file, 'utf8')
  const tampered = orig.replace('"worstCaseCostMicro": 500', '"worstCaseCostMicro": 0')
  assert.notEqual(tampered, orig)
  fs.writeFileSync(file, tampered)
  assert.throws(() => openPilotLedger(openOpts(dir)), (e) => e.code === 'LEDGER_CORRUPT')
  assert.equal(fs.readFileSync(file, 'utf8'), tampered, '损坏文件不被静默覆盖')
  fs.writeFileSync(file, orig)
  assert.throws(() => openPilotLedger(openOpts(dir, { permitId: 'other-permit' })), (e) => e.code === 'LEDGER_PERMIT_MISMATCH')
})

test('L6 相对路径拒绝、关闭后拒绝写入、halt 持久化并跨重开保持', (t) => {
  assert.throws(() => openPilotLedger(openOpts('relative/ledger')), (e) => e.code === 'INVALID_LEDGER_DIR')
  const dir = tempDir(t)
  const l = openPilotLedger(openOpts(dir))
  l.halt('USAGE_LIMIT_BREACH', Date.now())
  assert.equal(l.isHalted(), true)
  assert.throws(() => l.reserveStep({ stepId: 'x', routeKey: ROUTES[0], worstCaseCostMicro: 0, atMs: Date.now() }), (e) => e.code === 'LEDGER_HALTED')
  l.close()
  assert.throws(() => l.reserveStep({ stepId: 'y', routeKey: ROUTES[0], worstCaseCostMicro: 0, atMs: Date.now() }), (e) => e.code === 'LEDGER_CLOSED')
  const l2 = openPilotLedger(openOpts(dir))
  assert.equal(l2.isHalted(), true)
  assert.equal(l2.haltCode(), 'USAGE_LIMIT_BREACH')
  l2.close()
})
