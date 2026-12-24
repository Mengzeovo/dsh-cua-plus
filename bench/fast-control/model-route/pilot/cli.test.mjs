import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { fileURLToPath } from 'node:url'
import { parsePilotArgs, runPilotInteractive, promptMaskedKey } from './run-pilot.mjs'
import { validateWorkerArgs, computeWorkerProof } from './host-worker.mjs'
import { openPilotLedger } from '../../../../fast-control/model-route/pilot/ledger.mjs'
import { PILOT_LIMITS, PILOT_PERMIT_ID, PILOT_ROUTE_KEYS, slotStepId } from '../../../../fast-control/model-route/pilot/plan.mjs'
import { PILOT_FIXED_DSH_INSTALL_DIR, PILOT_FIXED_ELECTRON_EXE, PILOT_FIXED_LEDGER_DIR } from '../../../../fast-control/model-route/pilot/contract.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const cliPath = path.join(here, 'run-pilot.mjs')
const workerPath = path.join(here, 'host-worker.mjs')

function tempDir(t) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pilot-cli-r1-'))
  t.after(() => { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} })
  return d
}
class MemOut {
  constructor() { this.chunks = []; this.isTTY = true }
  write(s) { this.chunks.push(String(s)); return true }
  text() { return this.chunks.join('') }
}

function fakeChild(opts = {}) {
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  child.killedWith = []
  child.stdinChunks = []
  child.kill = (sig) => { child.killedWith.push(sig ?? 'SIGTERM'); if (opts.closeOnKill !== false) queueMicrotask(() => child.emit('close', null, 'SIGKILL')); return true }
  child.stdin = {
    write(s) { child.stdinChunks.push(String(s)); return true },
    end() { child.stdinEnded = true },
  }
  return child
}

test('C1 正式 CLI 拒绝 --ledger-dir/--electron-exe/--dsh-install-dir 及命令行 Key；固定常量指向许可专属账本', () => {
  assert.equal(PILOT_FIXED_DSH_INSTALL_DIR, 'E:/DeepseekHarness/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh')
  assert.equal(PILOT_FIXED_ELECTRON_EXE, 'E:/DeepseekHarness/DeepSeek Harness.exe')
  assert.equal(PILOT_FIXED_LEDGER_DIR, 'D:/0-CodeVault/dsh-cua-plus/.scratch/v0.3.0-fast-control/evidence/subscription-pilot/2026-12-24-subscription-only')
  const ok = parsePilotArgs(['--provider', 'huoshan', '--product', 'agent-plan'])
  assert.equal(ok.target.baseURL, 'https://ark.cn-beijing.volces.com/api/plan/v3')
  for (const flag of ['--ledger-dir', '--electron-exe', '--dsh-install-dir']) {
    assert.throws(() => parsePilotArgs(['--provider', 'huoshan', flag, path.resolve('D:/x')]), (e) => e.code === 'FORBIDDEN_ARGUMENT')
  }
  assert.throws(() => parsePilotArgs(['--provider', 'huoshan', '--key', 'k']), (e) => e.code === 'KEY_ARGUMENT_FORBIDDEN')
  assert.throws(() => parsePilotArgs(['--provider', 'both']), (e) => e.code === 'ROUTE_NOT_IN_PLAN')
  assert.throws(() => parsePilotArgs(['--provider', 'huoshan', '--provider', 'kimi-coding']), (e) => e.code === 'DUPLICATE_PROVIDER')
  assert.throws(() => parsePilotArgs(['--provider', 'kimi-coding', '--product', 'coding']), (e) => e.code === 'PRODUCT_NOT_SUPPORTED')
})

test('C2 非交互真实 CLI 阻断且不创建固定许可账本目录', (t) => {
  assert.equal(fs.existsSync(PILOT_FIXED_LEDGER_DIR), false, '测试前固定许可目录不应存在')
  const r = spawnSync(process.execPath, [cliPath, '--provider', 'kimi-coding'], { input: 'piped-secret-key-123456\n', encoding: 'utf8', timeout: 10000 })
  assert.equal(r.status, 2)
  assert.match(r.stderr + r.stdout, /NON_INTERACTIVE_BLOCKED/)
  assert.ok(!(r.stderr + r.stdout).includes('piped-secret-key-123456'))
  assert.equal(fs.existsSync(PILOT_FIXED_LEDGER_DIR), false)
})

test('C3 真实 CLI 携带 --ledger-dir/--electron-exe 立即以 FORBIDDEN_ARGUMENT 拒绝且不建目录', (t) => {
  const dir = tempDir(t)
  const targetLedger = path.join(dir, 'evil-ledger')
  const r = spawnSync(process.execPath, [cliPath, '--provider', 'huoshan', '--ledger-dir', targetLedger], { input: 'x', encoding: 'utf8' })
  assert.equal(r.status, 2)
  assert.match(r.stderr + r.stdout, /FORBIDDEN_ARGUMENT/)
  assert.equal(fs.existsSync(targetLedger), false)
  assert.equal(fs.existsSync(PILOT_FIXED_LEDGER_DIR), false)
})

test('C4 rawMode 设置抛错或未真正进入 raw 立即拒绝，绝不读取可能回显的键入', async () => {
  const throwingInput = Object.assign(new EventEmitter(), { isTTY: true, isRaw: false, setRawMode() { throw new Error('mode fail') }, pause() {} })
  const p1 = promptMaskedKey(throwingInput, new MemOut(), 'label: ')
  await assert.rejects(p1, (e) => e.code === 'RAW_MODE_FAILED')
  throwingInput.emit('keypress', 'a', { name: 'a' })
  const notRawInput = Object.assign(new EventEmitter(), { isTTY: true, isRaw: false, setRawMode() { return this }, pause() {} })
  await assert.rejects(promptMaskedKey(notRawInput, new MemOut(), 'label: '), (e) => e.code === 'RAW_MODE_FAILED')
  await assert.rejects(promptMaskedKey(new EventEmitter(), new MemOut(), 'label: '), (e) => e.code === 'RAW_MODE_FAILED')
})

test('C5 无密钥/非法 Key/拒绝确认均在 spawn 前阻断', async (t) => {
  const dir = tempDir(t)
  for (const [secret, confirm, expected] of [['', 'y', 'MISSING_KEY'], ['   ', 'y', 'MISSING_KEY'], ['  bad key ', 'y', 'INVALID_KEY_FORMAT'], ['sk-valid-key-123', 'n', 'ABORTED_BY_USER']]) {
    let spawned = 0
    const out = new MemOut(), err = new MemOut()
    const res = await runPilotInteractive({
      target: { routeKey: 'huoshan/deepseek-v4.1-flash-1214', provider: 'huoshan', product: 'coding' },
      ledgerDir: path.join(dir, expected), dshInstallDir: PILOT_FIXED_DSH_INSTALL_DIR, electronExe: PILOT_FIXED_ELECTRON_EXE,
      isInteractive: true, promptSecret: async () => secret, promptLine: async () => confirm,
      spawnImpl: () => { spawned++ }, stdout: out, stderr: err,
    })
    assert.equal(res.exitCode, 2)
    assert.equal(res.code, expected)
    assert.equal(spawned, 0)
  }
})

function startHandshakeFake(behavior) {
  const captured = []
  const spawnImpl = (cmd, args, options) => {
    const child = fakeChild({ closeOnKill: false })
    const rec = { cmd, args, options, child, startMsg: null, stdinRaw: '' }
    captured.push(rec)
    const challenge = 'a'.repeat(32)
    let buf = ''
    child.stdin.write = (s) => {
      const str = String(s)
      child.stdinChunks.push(str)
      buf += str
      let idx
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx); buf = buf.slice(idx + 1)
        if (!line.trim()) continue
        const msg = JSON.parse(line)
        if (msg.type === 'start') {
          rec.startMsg = msg
          behavior.onStart(child, msg, challenge)
        } else if (msg.type === 'abort') {
          rec.aborted = true
          behavior.onAbort?.(child)
        }
      }
      return true
    }
    queueMicrotask(() => { if (!child.killedWith.length) child.stdout.emit('data', 'PILOT_CHALLENGE=' + challenge + '\n') })
    return child
  }
  return { spawnImpl, captured }
}

test('C5b 账本已有满 3 槽或仅 1 槽失败预留时均在提示 Key 前阻断补跑', async (t) => {
  const dir = tempDir(t)
  for (const mode of ['full', 'partial']) {
    const ledgerDir = path.join(dir, mode)
    const l = openPilotLedger({ ledgerDir, permitId: PILOT_PERMIT_ID, routeKeys: [...PILOT_ROUTE_KEYS], maxPerRoute: 3, maxTotalCalls: 6 })
    const n = mode === 'full' ? 3 : 1
    for (let i = 0; i < n; i++) {
      const stepId = slotStepId('huoshan/deepseek-v4.1-flash-1214', i)
      l.reserveStep({ stepId, routeKey: 'huoshan/deepseek-v4.1-flash-1214', attemptIndex: i })
      l.settleStep({ stepId, outcome: mode === 'partial' && i === 0 ? 'failed' : 'proposal', code: mode === 'partial' && i === 0 ? 'MODEL_PROVIDER_ERROR' : 'OK', possiblyDispatched: true, proposalKind: 'choose', proposalIndex: 0 })
    }
    l.close()
    let prompted = 0
    const res = await runPilotInteractive({
      target: { routeKey: 'huoshan/deepseek-v4.1-flash-1214', provider: 'huoshan', product: 'agent-plan' },
      ledgerDir, dshInstallDir: PILOT_FIXED_DSH_INSTALL_DIR, electronExe: PILOT_FIXED_ELECTRON_EXE,
      isInteractive: true, promptSecret: async () => { prompted++; return 'sk-x' }, promptLine: async () => 'y',
      spawnImpl: () => { throw new Error('must not spawn') }, stdout: new MemOut(), stderr: new MemOut(),
    })
    assert.equal(res.exitCode, 2)
    assert.equal(res.code, 'ROUTE_ALREADY_ATTEMPTED_NO_RESUME')
    assert.equal(prompted, 0)
  }
})

test('C6 握手后子进程原始 stdout/stderr/额外响应字段一律丢弃，仅输出严格白名单字段', async (t) => {
  const dir = tempDir(t)
  const key = 'sk-interactive-SECRET-9988776655'
  const { spawnImpl, captured } = startHandshakeFake({
    onStart: (child, msg, challenge) => {
      queueMicrotask(() => {
        child.stderr.emit('data', 'RAW_STDERR_SECRET ' + key + ' stack details\n')
        child.stdout.emit('data', 'RAW_STDOUT_SECRET ' + key + '\n')
        child.stdout.emit('data', 'PILOT_LIVE_RESULT=' + JSON.stringify({
          routeKey: msg.job.routeKey, product: 'coding', baseURL: 'https://ark.cn-beijing.volces.com/api/coding/v3',
          model: 'deepseek-v4.1-flash-1214', reasoningEffort: 'low', httpAttemptsTotal: 3, routeCountBefore: 0, routeCountAfter: 3,
          totalAdmittedBefore: 0, totalAdmittedAfter: 3, fetchStubbed: false, realModelTested: true,
          promptEcho: 'sensitive-page-text-must-never-appear', modelRawText: key,
          steps: [{ slotIndex: 0, stepId: 'pilot-v1:x', outcome: 'proposal', code: 'OK', durationMs: 15, httpAttempts: 1, candidateIndex: 0, proposalKind: 'choose', rawText: key, secretField: key }],
        }) + '\n')
        child.emit('close', 0, null)
      })
    },
  })
  const out = new MemOut(), err = new MemOut()
  const res = await runPilotInteractive({
    target: { routeKey: 'huoshan/deepseek-v4.1-flash-1214', provider: 'huoshan', product: 'coding' },
    ledgerDir: path.join(dir, 'ledger'), dshInstallDir: PILOT_FIXED_DSH_INSTALL_DIR, electronExe: PILOT_FIXED_ELECTRON_EXE,
    isInteractive: true, promptSecret: async () => key, promptLine: async () => 'y',
    spawnImpl, stdout: out, stderr: err, env: { PATH: 'C:/Windows', ARK_API_KEY: 'env-decoy' },
  })
  assert.equal(res.exitCode, 0, err.text())
  const rec = captured[0]
  assert.ok(!rec.args.join(' ').includes(key), 'Key 不在子进程 argv')
  assert.ok(!Object.values(rec.options.env).some((v) => String(v).includes(key)), 'Key 不在子进程 env')
  assert.equal(rec.options.env.ARK_API_KEY, undefined)
  assert.equal(rec.startMsg.job.key, key, 'Key 仅在 stdin JSON 帧中')
  assert.equal(rec.startMsg.proof, computeWorkerProof('a'.repeat(32), rec.args[3]))
  const allOut = out.text() + err.text()
  for (const forbidden of [key, 'RAW_STDERR_SECRET', 'RAW_STDOUT_SECRET', 'sensitive-page-text-must-never-appear', 'modelRawText', 'rawText', 'secretField', 'env-decoy']) {
    assert.ok(!allOut.includes(forbidden), '父进程输出不得包含: ' + forbidden)
  }
  assert.ok(!JSON.stringify(res.summary).includes('rawText'))
})

test('C7 子进程异常时绝不转发 stderr 原文，只放行白名单错误码；未知异常统一 CHILD_FAILED', async (t) => {
  const dir = tempDir(t)
  const key = 'sk-secret-error-test-777777'
  for (const [rawErr, expectedExit, expectedCode] of [
    ['TypeError: leaked ' + key + '\n at C:/secret/file.js:1', 1, 'CHILD_FAILED'],
    ['garbage secret\nPILOT_WORKER_ERROR=MISSING_OR_INVALID_KEY\nmore secret ' + key, 2, 'MISSING_OR_INVALID_KEY'],
  ]) {
    const { spawnImpl } = startHandshakeFake({ onStart: (child) => { queueMicrotask(() => { child.stderr.emit('data', rawErr); child.emit('close', expectedExit, null) }) } })
    const out = new MemOut(), err = new MemOut()
    const res = await runPilotInteractive({
      target: { routeKey: 'huoshan/deepseek-v4.1-flash-1214', provider: 'huoshan', product: 'coding' },
      ledgerDir: path.join(dir, Math.random().toString(36).slice(2)), dshInstallDir: PILOT_FIXED_DSH_INSTALL_DIR, electronExe: PILOT_FIXED_ELECTRON_EXE,
      isInteractive: true, promptSecret: async () => key, promptLine: async () => 'y',
      spawnImpl, stdout: out, stderr: err,
    })
    assert.equal(res.exitCode, expectedExit)
    assert.equal(res.code, expectedCode)
    const allOut = out.text() + err.text()
    assert.ok(!allOut.includes(key) && !allOut.includes('TypeError') && !allOut.includes('C:/secret'))
  }
})

test('C8 Ctrl+C(SIGINT) 立即通知中止并强杀子进程，阻止后续步骤且忽略迟到输出', async (t) => {
  const dir = tempDir(t)
  const sigTarget = new EventEmitter()
  const { spawnImpl, captured } = startHandshakeFake({
    onStart: () => {}, // 永不自行结束，模拟在途或即将进入下一槽
  })
  const out = new MemOut(), err = new MemOut()
  const pending = runPilotInteractive({
    target: { routeKey: 'huoshan/deepseek-v4.1-flash-1214', provider: 'huoshan', product: 'coding' },
    ledgerDir: path.join(dir, 'sigint-ledger'), dshInstallDir: PILOT_FIXED_DSH_INSTALL_DIR, electronExe: PILOT_FIXED_ELECTRON_EXE,
    isInteractive: true, promptSecret: async () => 'sk-sigint-key-123456', promptLine: async () => 'y',
    spawnImpl, stdout: out, stderr: err, signalTarget: sigTarget,
  })
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(captured.length, 1)
  sigTarget.emit('SIGINT')
  const res = await pending
  assert.equal(res.exitCode, 2)
  assert.equal(res.code, 'USER_INTERRUPTED')
  assert.ok(captured[0].child.killedWith.length >= 1, '必须调用 child.kill')
  assert.equal(captured[0].aborted, true, '已向子进程发送 abort 帧')
  const before = out.text() + err.text()
  captured[0].child.stdout.emit('data', 'late secret raw output')
  captured[0].child.emit('close', 0, null)
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(out.text() + err.text(), before, '结束后迟到事件被忽略')
  assert.equal(sigTarget.listenerCount('SIGINT'), 0, 'SIGINT 监听器已清理')
})

test('C9 worker 拒绝无启动令牌的任意 stdin 直跑，并校验握手 proof', async (t) => {
  assert.throws(() => validateWorkerArgs([]), (e) => e.code === 'DIRECT_WORKER_RUN_FORBIDDEN')
  assert.throws(() => validateWorkerArgs(['--pilot-child', 'bad']), (e) => e.code === 'DIRECT_WORKER_RUN_FORBIDDEN')
  const token = crypto.randomBytes(32).toString('hex')
  assert.deepEqual(validateWorkerArgs(['--pilot-child', token]), { channelToken: token })
  if (!fs.existsSync('E:/DeepseekHarness/DeepSeek Harness.exe')) return t.skip('缺少 Electron')
  const dir = tempDir(t)
  const attackerLedger = path.join(dir, 'attacker-ledger')
  const env = { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, ELECTRON_RUN_AS_NODE: '1' }
  const r1 = spawnSync('E:/DeepseekHarness/DeepSeek Harness.exe', ['--expose-internals', workerPath], {
    input: JSON.stringify({ routeKey: 'kimi-coding/k3.2-flash', key: 'k', ledgerDir: attackerLedger }) + '\n',
    encoding: 'utf8', timeout: 20000, windowsHide: true, env,
  })
  assert.equal(r1.status, 2, r1.stderr)
  assert.match(r1.stderr, /DIRECT_WORKER_RUN_FORBIDDEN/)
  assert.equal(fs.existsSync(attackerLedger), false)
  assert.equal(fs.existsSync(PILOT_FIXED_LEDGER_DIR), false)

  const r2 = spawnSync('E:/DeepseekHarness/DeepSeek Harness.exe', ['--expose-internals', workerPath, '--pilot-child', token], {
    input: JSON.stringify({ type: 'start', token, proof: 'wrong-proof', job: { routeKey: 'kimi-coding/k3.2-flash', key: '' } }) + '\n',
    encoding: 'utf8', timeout: 20000, windowsHide: true, env,
  })
  assert.equal(r2.status, 2, r2.stderr)
  assert.match(r2.stderr, /WORKER_HANDSHAKE_FAILED/)
  assert.match(r2.stdout, /PILOT_CHALLENGE=[a-f0-9]{32}/)
  assert.equal(fs.existsSync(PILOT_FIXED_LEDGER_DIR), false)
})
