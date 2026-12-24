import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { fileURLToPath } from 'node:url'
import { parsePilotArgs, runPilotCli } from './run-pilot.mjs'
import { openPilotLedger } from '../../../../fast-control/model-route/pilot/ledger.mjs'
import { PILOT_LIMITS, PILOT_PERMIT_ID, PILOT_ROUTE_KEYS, slotStepId } from '../../../../fast-control/model-route/pilot/plan.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const cliPath = path.join(here, 'run-pilot.mjs')
const workerPath = path.join(here, 'host-worker.mjs')
const ELECTRON_EXE = 'E:/DeepseekHarness/DeepSeek Harness.exe'
const DSH_ANCHOR = 'E:/DeepseekHarness/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh'

function tempDir(t) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pilot-cli-test-'))
  t.after(() => { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} })
  return d
}

class MemOut {
  constructor() { this.chunks = []; this.isTTY = true }
  write(s) { this.chunks.push(String(s)); return true }
  text() { return this.chunks.join('') }
}

function fakeSpawnFactory(handler, captured) {
  return (cmd, args, options) => {
    const child = new EventEmitter()
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    let stdinData = ''
    child.stdin = {
      write(s) { stdinData += String(s); return true },
      end() { captured.push({ cmd, args, options, stdinData }); handler(child, JSON.parse(stdinData)) },
    }
    child.kill = () => true
    return child
  }
}

const BASE_ARGS = (dir) => ['--provider', 'huoshan', '--ledger-dir', dir]

test('C1 参数解析：拒绝命令行 Key、双提供方、相对路径、非法产品与缺参数', () => {
  const dir = path.resolve('D:/pilot-ledger-example')
  const ok = parsePilotArgs(['--provider', 'huoshan', '--product', 'agent-plan', '--ledger-dir', dir])
  assert.equal(ok.target.baseURL, 'https://ark.cn-beijing.volces.com/api/plan/v3')
  assert.equal(parsePilotArgs(['--provider', 'huoshan', '--ledger-dir', dir]).target.baseURL, 'https://ark.cn-beijing.volces.com/api/coding/v3')
  assert.equal(parsePilotArgs(['--provider', 'kimi-coding', '--ledger-dir', dir]).target.model, 'k3.2-flash')
  const throwsCode = (argv, code) => assert.throws(() => parsePilotArgs(argv), (e) => e.code === code)
  throwsCode(['--provider', 'huoshan', '--ledger-dir', dir, '--key', 'secret'], 'KEY_ARGUMENT_FORBIDDEN')
  throwsCode(['--provider', 'huoshan', '--ledger-dir', dir, '--api-key', 'secret'], 'KEY_ARGUMENT_FORBIDDEN')
  throwsCode(['--provider', 'both', '--ledger-dir', dir], 'ROUTE_NOT_IN_PLAN')
  throwsCode(['--provider', 'huoshan', '--provider', 'kimi-coding', '--ledger-dir', dir], 'DUPLICATE_PROVIDER')
  throwsCode(['--provider', 'kimi-coding', '--product', 'coding', '--ledger-dir', dir], 'PRODUCT_NOT_SUPPORTED')
  throwsCode(['--provider', 'huoshan'], 'LEDGER_DIR_REQUIRED')
  throwsCode(['--provider', 'huoshan', '--ledger-dir', 'rel/dir'], 'INVALID_LEDGER_DIR')
})

test('C2 非交互终端直接阻断：真实 CLI 进程退出码 2，不读管道 Key、不建账本、不派发', (t) => {
  const dir = tempDir(t)
  const ledgerDir = path.join(dir, 'ledger')
  const r = spawnSync(process.execPath, [cliPath, '--provider', 'kimi-coding', '--ledger-dir', ledgerDir], { input: 'fake-key-should-not-read\n', encoding: 'utf8', timeout: 10000 })
  assert.equal(r.status, 2, r.stderr)
  assert.match(r.stderr + r.stdout, /NON_INTERACTIVE_BLOCKED/)
  assert.ok(!(r.stderr + r.stdout).includes('fake-key-should-not-read'))
  assert.equal(fs.existsSync(path.join(ledgerDir, 'ledger.json')), false)
})

test('C3 命令行传 Key 在非交互下也优先拒绝且不回显 Key', (t) => {
  const dir = tempDir(t)
  const r = spawnSync(process.execPath, [cliPath, '--provider', 'huoshan', '--ledger-dir', path.join(dir, 'l'), '--key', 'cli-secret-123456'], { encoding: 'utf8' })
  assert.equal(r.status, 2)
  assert.match(r.stderr + r.stdout, /KEY_ARGUMENT_FORBIDDEN/)
  assert.ok(!(r.stderr + r.stdout).includes('cli-secret-123456'))
})

test('C4 无密钥或用户拒绝确认均在 spawn 前阻断，绝不发请求', async (t) => {
  const dir = tempDir(t)
  for (const [secret, confirm, expected] of [['', 'y', 'MISSING_KEY'], ['   ', 'y', 'MISSING_KEY'], ['  bad key ', 'y', 'INVALID_KEY_FORMAT'], ['sk-valid-key-123', 'n', 'ABORTED_BY_USER']]) {
    const out = new MemOut(), err = new MemOut()
    let spawned = 0
    const res = await runPilotCli({
      argv: BASE_ARGS(path.join(dir, 'l-' + expected)), isInteractive: true,
      promptSecret: async () => secret, promptLine: async () => confirm,
      spawnImpl: () => { spawned++ }, stdout: out, stderr: err,
    })
    assert.equal(res.exitCode, 2)
    assert.equal(res.code, expected)
    assert.equal(spawned, 0)
    assert.ok(!(out.text() + err.text()).includes('sk-valid-key-123'))
  }
})

test('C5 账本满 3 次或已熔断时在提示 Key 前阻断', async (t) => {
  const dir = tempDir(t)
  const ledgerDir = path.join(dir, 'full')
  const l = openPilotLedger({ ledgerDir, permitId: PILOT_PERMIT_ID, routeKeys: [...PILOT_ROUTE_KEYS], maxPerRoute: 3, maxTotalCalls: 6 })
  for (let i = 0; i < 3; i++) l.reserveStep({ stepId: slotStepId('huoshan/deepseek-v4.1-flash-1214', i), routeKey: 'huoshan/deepseek-v4.1-flash-1214', attemptIndex: i })
  l.close()
  let prompted = 0
  const res = await runPilotCli({
    argv: BASE_ARGS(ledgerDir), isInteractive: true,
    promptSecret: async () => { prompted++; return 'sk-x' }, promptLine: async () => 'y',
    spawnImpl: () => { throw new Error('must not spawn') }, stdout: new MemOut(), stderr: new MemOut(),
  })
  assert.equal(res.exitCode, 2)
  assert.equal(res.code, 'ROUTE_SLOTS_EXHAUSTED')
  assert.equal(prompted, 0)
})

test('C6 交互输入仅经 stdin 管道传给隔离子进程，命令行/环境无 Key，子输出泄露 Key 也会被父进程脱敏', async (t) => {
  const dir = tempDir(t)
  const key = 'sk-interactive-SECRET-9988776655'
  const out = new MemOut(), err = new MemOut()
  const captured = []
  const spawnImpl = fakeSpawnFactory((child, job) => {
    queueMicrotask(() => {
      child.stdout.emit('data', Buffer.from('PILOT_LIVE_RESULT=' + JSON.stringify({ routeKey: job.routeKey, httpAttemptsTotal: 3, steps: [{ slotIndex: 0, outcome: 'proposal' }], echo: 'contains-' + job.key }) + '\n'))
      child.stderr.emit('data', Buffer.from('debug stray ' + job.key + ' Authorization: Bearer ' + job.key + '\n'))
      child.emit('close', 0, null)
    })
  }, captured)
  let secretCalls = 0
  const res = await runPilotCli({
    argv: BASE_ARGS(path.join(dir, 'ledger')), isInteractive: true,
    promptSecret: async (label) => { secretCalls++; assert.ok(label.includes('huoshan')); return key },
    promptLine: async () => 'y',
    spawnImpl, stdout: out, stderr: err,
    env: { PATH: 'C:/Windows/System32', ARK_API_KEY: 'env-decoy-111', MOONSHOT_API_KEY: 'env-decoy-222' },
  })
  assert.equal(res.exitCode, 0, err.text())
  assert.equal(secretCalls, 1, '只提示一次本提供方 Key')
  assert.equal(captured.length, 1)
  const c = captured[0]
  assert.ok(!c.args.join(' ').includes(key), 'Key 不在子进程命令行')
  assert.ok(!Object.values(c.options.env).some((v) => String(v).includes(key)), 'Key 不在子进程环境')
  assert.equal(c.options.env.ARK_API_KEY, undefined)
  assert.equal(c.options.env.MOONSHOT_API_KEY, undefined)
  assert.equal(c.options.env.ELECTRON_RUN_AS_NODE, '1')
  const payload = JSON.parse(c.stdinData)
  assert.equal(payload.key, key)
  assert.equal(payload.routeKey, 'huoshan/deepseek-v4.1-flash-1214')
  assert.ok(!out.text().includes(key), '父进程 stdout 已脱敏')
  assert.ok(!err.text().includes(key), '父进程 stderr 已脱敏')
  assert.ok(!out.text().includes('env-decoy-111'))
})

test('C7 真实宿主 worker 入口收到空 Key 时以退出码 2 阻断且零出网', (t) => {
  if (!fs.existsSync(ELECTRON_EXE) || !fs.existsSync('E:/DeepseekHarness/resources/app.asar')) return t.skip('缺少 Electron')
  const dir = tempDir(t)
  const payload = JSON.stringify({ routeKey: 'kimi-coding/k3.2-flash', product: 'kimi-code', key: '', ledgerDir: path.join(dir, 'l'), dshInstallDir: DSH_ANCHOR })
  const r = spawnSync(ELECTRON_EXE, ['--expose-internals', workerPath], {
    input: payload, encoding: 'utf8', timeout: 20000, windowsHide: true,
    env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, ELECTRON_RUN_AS_NODE: '1' },
  })
  assert.equal(r.status, 2, r.stderr + r.stdout)
  assert.match(r.stderr + r.stdout, /MISSING_OR_INVALID_KEY/)
  assert.equal(fs.existsSync(path.join(dir, 'l', 'ledger.json')), false)
})
