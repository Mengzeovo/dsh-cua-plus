// 用户本机交互终端入口：固定安装锚点与固定许可账本，只接受 --provider/--product。
// 遮蔽读取临时订阅 Key（仅内存）-> stdin 管道 + 挑战握手 -> 隔离 rc.4 子进程；输出严格白名单脱敏。
import crypto from 'node:crypto'
import path from 'node:path'
import readline from 'node:readline'
import { spawn as nodeSpawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { openPilotLedger } from '../../../../fast-control/model-route/pilot/ledger.mjs'
import { PILOT_LIMITS, PILOT_PERMIT_ID, PILOT_ROUTE_KEYS, resolveRouteTarget, slotStepId } from '../../../../fast-control/model-route/pilot/plan.mjs'
import {
  PILOT_FIXED_DSH_INSTALL_DIR, PILOT_FIXED_ELECTRON_EXE, PILOT_FIXED_LEDGER_DIR,
  WORKER_ERROR_WHITELIST, sanitizePilotSummary,
} from '../../../../fast-control/model-route/pilot/contract.mjs'
import { computeWorkerProof } from './host-worker.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const worktreeRoot = path.resolve(here, '..', '..', '..', '..')
const SAFE_CODE_RE = /^[A-Z][A-Z0-9_]{0,63}$/
const SAFE_ENV_KEYS = ['PATH', 'SystemRoot', 'WINDIR', 'SystemDrive', 'TEMP', 'TMP', 'USERPROFILE', 'COMSPEC']

export class PilotCliError extends Error {
  constructor(code, message = code) { super(message); this.name = 'PilotCliError'; this.code = code }
}
const fail = (code, msg) => { throw new PilotCliError(code, msg) }

export function usageText() {
  return [
    '用法（必须在您本机的交互终端 PowerShell / Windows Terminal 中直接运行；禁止管道、重定向或 CI）：',
    '  node bench/fast-control/model-route/pilot/run-pilot.mjs --provider huoshan [--product coding|agent-plan]',
    '  node bench/fast-control/model-route/pilot/run-pilot.mjs --provider kimi-coding',
    '',
    '固定边界：',
    '  - 安装锚点与本许可唯一持久账本固定（账本在 D:/0-CodeVault/dsh-cua-plus/.scratch/v0.3.0-fast-control/evidence/subscription-pilot/2026-12-24-subscription-only）。',
    '    不接受 --ledger-dir、--electron-exe、--dsh-install-dir，也不接受任何命令行 Key。',
    '  - 每次只测一家候选（Low、固定合成候选、无工具、零重试）；运行中按 Ctrl+C 立即中止并终止子进程，不再进入下一步。',
    '  - 固定许可账本限制每模型 ≤3、合计 ≤6；已预留槽位遇失败/取消不退还；已开始的路线绝不自动续跑补发。',
    '  - 退出码：0 已执行（或 --help）；2 门禁阻断/用户取消未继续；1 子进程异常或超时。只输出白名单错误码与白名单摘要字段。',
  ].join('\n')
}

export function parsePilotArgs(argv) {
  if (!Array.isArray(argv)) fail('INVALID_ARGUMENTS')
  const values = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--help' || a === '-h') { values.help = true; continue }
    if (/^--(key|api[-_]?key|token|secret|password)(=|$)/i.test(a)) fail('KEY_ARGUMENT_FORBIDDEN', '禁止命令行携带 Key')
    if (['--ledger-dir', '--electron-exe', '--dsh-install-dir'].includes(a) || /^(?:--ledger-dir|--electron-exe|--dsh-install-dir)=/.test(a)) fail('FORBIDDEN_ARGUMENT', '该路径/程序参数已固定，禁止覆盖')
    if (a !== '--provider' && a !== '--product') fail('UNKNOWN_ARGUMENT', '不支持的参数')
    const v = argv[i + 1]
    if (v === undefined || v.startsWith('--')) fail('MISSING_FLAG_VALUE')
    if (a === '--provider' && values.provider !== undefined) fail('DUPLICATE_PROVIDER')
    values[a.slice(2)] = v
    i += 1
  }
  if (values.help) return { help: true }
  const map = { huoshan: 'huoshan/deepseek-v4.1-flash-1214', 'kimi-coding': 'kimi-coding/k3.2-flash' }
  const routeKey = map[values.provider]
  if (!routeKey) fail('ROUTE_NOT_IN_PLAN')
  const target = resolveRouteTarget(routeKey, values.product !== undefined ? { product: values.product } : {})
  return { help: false, target }
}

export function promptMaskedKey(input, output, label) {
  return new Promise((resolve, reject) => {
    const cleanupFailed = () => {
      try { if (input && typeof input.setRawMode === 'function') input.setRawMode(false) } catch {}
      try { input?.pause?.() } catch {}
    }
    if (!input || input.isTTY !== true || typeof input.setRawMode !== 'function') {
      reject(new PilotCliError('RAW_MODE_FAILED', 'rawMode 不可用'))
      return
    }
    try { input.setRawMode(true) } catch {
      cleanupFailed()
      reject(new PilotCliError('RAW_MODE_FAILED', 'rawMode 设置抛错'))
      return
    }
    if (input.isRaw !== true) {
      cleanupFailed()
      reject(new PilotCliError('RAW_MODE_FAILED', 'rawMode 未生效'))
      return
    }
    output.write(label)
    const chars = []
    let done = false
    const cleanup = () => {
      if (done) return
      done = true
      input.off('keypress', onKey)
      try { input.setRawMode(false) } catch {}
      try { input.pause() } catch {}
    }
    const onKey = (str, key) => {
      try {
        if ((key && key.ctrl && key.name === 'c') || str === '\u0003') {
          cleanup(); output.write('\n')
          reject(new PilotCliError('KEY_INPUT_CANCELLED'))
          return
        }
        if ((key && (key.name === 'return' || key.name === 'enter')) || str === '\r' || str === '\n') {
          cleanup(); output.write('\n')
          resolve(chars.join(''))
          return
        }
        if ((key && key.name === 'backspace') || str === '\x7f' || str === '\b') {
          if (chars.length) { chars.pop(); output.write('\b \b') }
          return
        }
        if (typeof str === 'string' && str.length === 1 && str.charCodeAt(0) >= 33 && str.charCodeAt(0) <= 126) {
          chars.push(str); output.write('*')
        }
      } catch (e) {
        cleanup(); reject(new PilotCliError('KEY_INPUT_FAILED'))
      }
    }
    try {
      readline.emitKeypressEvents(input)
      input.resume()
      input.on('keypress', onKey)
    } catch {
      cleanup(); reject(new PilotCliError('RAW_MODE_FAILED'))
    }
  })
}

function askLine(input, output, question, signalTarget = process) {
  return new Promise((resolve, reject) => {
    const rl = readline.createInterface({ input, output })
    const onInt = () => { rl.close(); reject(new PilotCliError('ABORTED_BY_USER')) }
    signalTarget?.once?.('SIGINT', onInt)
    rl.question(question, (answer) => {
      signalTarget?.off?.('SIGINT', onInt)
      rl.close()
      resolve(answer)
    })
  })
}

const safeCode = (e, fallback) => typeof e?.code === 'string' && SAFE_CODE_RE.test(e.code) ? e.code : fallback

function extractWhitelistedWorkerError(stderrText, childExitCode) {
  const re = /(?:^|\r?\n)PILOT_WORKER_ERROR=([A-Z][A-Z0-9_]{0,63})(?=\r?\n|$)/g
  let m
  while ((m = re.exec(stderrText)) !== null) {
    if (WORKER_ERROR_WHITELIST.has(m[1])) return { exitCode: childExitCode === 2 ? 2 : 1, code: m[1] }
  }
  return { exitCode: 1, code: 'CHILD_FAILED' }
}

export async function runPilotInteractive(opts = {}) {
  const stdout = opts.stdout ?? process.stdout
  const stderr = opts.stderr ?? process.stderr
  const env = opts.env ?? process.env
  const spawnImpl = opts.spawnImpl ?? nodeSpawn
  const signalTarget = opts.signalTarget ?? process
  const isInteractive = opts.isInteractive ?? (Boolean(process.stdin.isTTY) && Boolean(process.stdout.isTTY))
  const input = opts.input ?? process.stdin
  const promptSecret = opts.promptSecret ?? ((label) => promptMaskedKey(input, opts.terminalOutput ?? process.stdout, label))
  const promptLine = opts.promptLine ?? ((q) => askLine(input, opts.terminalOutput ?? process.stdout, q, signalTarget))

  let target
  try {
    if (!opts.target?.routeKey) fail('ROUTE_NOT_IN_PLAN')
    target = resolveRouteTarget(opts.target.routeKey, opts.target.routeKey.startsWith('huoshan/') && opts.target.product ? { product: opts.target.product } : {})
  } catch (e) {
    const code = safeCode(e, 'ROUTE_NOT_IN_PLAN')
    stderr.write('阻断：' + code + '\n')
    return { exitCode: 2, code }
  }
  if (!isInteractive) {
    stderr.write('阻断：NON_INTERACTIVE_BLOCKED —— 必须在您本机的交互终端直接运行，未读取 Key、零请求。\n')
    return { exitCode: 2, code: 'NON_INTERACTIVE_BLOCKED' }
  }
  const ledgerDir = opts.ledgerDir
  const dshInstallDir = opts.dshInstallDir
  const electronExe = opts.electronExe
  if (![ledgerDir, dshInstallDir, electronExe].every((p) => typeof p === 'string' && path.isAbsolute(p))) {
    stderr.write('阻断：INVALID_FIXED_PATH\n')
    return { exitCode: 2, code: 'INVALID_FIXED_PATH' }
  }

  try {
    const ledger = openPilotLedger({
      ledgerDir, permitId: PILOT_PERMIT_ID, routeKeys: [...PILOT_ROUTE_KEYS],
      maxPerRoute: PILOT_LIMITS.maxPerRoute, maxTotalCalls: PILOT_LIMITS.maxTotalCalls,
    })
    let halted = false
    let routeUsed = 0
    let anyFree = false
    try {
      halted = ledger.isHalted()
      routeUsed = ledger.routeCounts()[target.routeKey] ?? 0
      anyFree = [0, 1, 2].some((s) => !ledger.hasStep(slotStepId(target.routeKey, s)))
    } finally { ledger.close() }
    if (halted) { stderr.write('阻断：LEDGER_HALTED\n'); return { exitCode: 2, code: 'LEDGER_HALTED' } }
    if (routeUsed > 0) { stderr.write('阻断：ROUTE_ALREADY_ATTEMPTED_NO_RESUME —— 该路线已有执行记录（成功/失败/撤销/中断/部分完成均不自动补跑），未提示输入 Key。\n'); return { exitCode: 2, code: 'ROUTE_ALREADY_ATTEMPTED_NO_RESUME' } }
    if (!anyFree) { stderr.write('阻断：ROUTE_SLOTS_EXHAUSTED\n'); return { exitCode: 2, code: 'ROUTE_SLOTS_EXHAUSTED' } }
  } catch (e) {
    const code = safeCode(e, 'LEDGER_PREFLIGHT_FAILED')
    stderr.write('阻断：' + code + (code === 'LEDGER_LOCKED' ? '（存在锁，绝不自动删锁）' : '') + '\n')
    return { exitCode: 2, code }
  }

  let key = ''
  try {
    key = await promptSecret(`请输入 ${target.provider} 的临时订阅 Key（输入以 * 遮蔽，仅内存使用）：`)
    if (typeof key !== 'string' || key.trim().length === 0) fail('MISSING_KEY')
    if (key.length > PILOT_LIMITS.maxKeyChars || !/^[\x21-\x7e]+$/.test(key)) fail('INVALID_KEY_FORMAT')
  } catch (e) {
    key = ''
    const code = safeCode(e, 'KEY_INPUT_FAILED')
    stderr.write('阻断：' + code + '，零请求。\n')
    return { exitCode: 2, code }
  }

  try {
    const confirm = await promptLine(`确认向 ${target.baseURL} 发送该模型剩余合成判断（${target.model}，low，零重试）？输入 y 确认：`)
    if (String(confirm).trim().toLowerCase() !== 'y') {
      key = ''; stderr.write('已取消：ABORTED_BY_USER（零请求）。\n'); return { exitCode: 2, code: 'ABORTED_BY_USER' }
    }
  } catch (e) {
    key = ''
    const code = safeCode(e, 'ABORTED_BY_USER')
    stderr.write('已取消：' + code + '（零请求）。\n')
    return { exitCode: 2, code }
  }

  const childEnv = { ELECTRON_RUN_AS_NODE: '1' }
  for (const k of SAFE_ENV_KEYS) if (typeof env?.[k] === 'string') childEnv[k] = env[k]
  const channelToken = crypto.randomBytes(32).toString('hex')
  const childArgs = ['--expose-internals', path.join(here, 'host-worker.mjs'), '--pilot-child', channelToken]

  return await new Promise((resolve) => {
    let scrubSecret = key
    key = ''
    let child
    try {
      child = spawnImpl(electronExe, childArgs, { cwd: worktreeRoot, env: childEnv, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    } catch {
      key = ''
      stderr.write('失败：SPAWN_FAILED\n')
      resolve({ exitCode: 1, code: 'SPAWN_FAILED' })
      return
    }
    let lineBuf = ''
    let errTail = ''
    let startSent = false
    let gotResult = false
    let rawResult = null
    let interrupted = false
    let settled = false
    let startupTimer = null
    let totalTimer = null
    const externalSignal = opts.signal ?? null

    const cleanupListeners = () => {
      if (startupTimer) clearTimeout(startupTimer)
      if (totalTimer) clearTimeout(totalTimer)
      signalTarget?.off?.('SIGINT', onInterrupt)
      signalTarget?.off?.('SIGTERM', onInterrupt)
      externalSignal?.removeEventListener?.('abort', onInterrupt)
    }

    const finish = (result) => {
      if (settled) return
      settled = true
      cleanupListeners()
      const clearScrub = () => { scrubSecret = '' }
      const scrub = (s) => scrubSecret ? s.split(scrubSecret).join('[已脱敏密钥]') : s
      if (interrupted) {
        stderr.write('已中止：USER_INTERRUPTED（已终止子进程，未转发子进程原始输出）。\n')
        resolve({ exitCode: 2, code: 'USER_INTERRUPTED' })
        return
      }
      if (result.exitCode === 0 && rawResult !== null) {
        const safe = sanitizePilotSummary(rawResult, target)
        rawResult = null
        if (safe) {
          const text = scrub(JSON.stringify(safe, null, 2))
          clearScrub()
          stdout.write(`执行结束：路线 ${safe.routeKey}，模型命中状态 ${safe.modelHitStatus}，路线累计名额 ${safe.routeCountAfter ?? '未知'}。\n`)
          stdout.write(text + '\n')
          resolve({ exitCode: 0, code: 'EXECUTED', summary: safe })
          return
        }
        stderr.write('失败：CHILD_INVALID_SUMMARY\n')
        resolve({ exitCode: 1, code: 'CHILD_INVALID_SUMMARY' })
        return
      }
      if (result.exitCode === 1 && result.code && result.code !== 'CHILD_FAILED') {
        stderr.write('失败：' + result.code + '\n')
        resolve(result)
        return
      }
      const mapped = extractWhitelistedWorkerError(errTail, result.childExitCode ?? result.exitCode ?? 1)
      errTail = ''
      stderr.write('子进程未交付有效结果：' + mapped.code + '（仅白名单错误码）\n')
      resolve(mapped)
    }

    const interruptNow = (code) => {
      if (settled || interrupted) return
      interrupted = true
      try { child.stdin.write(JSON.stringify({ type: 'abort' }) + '\n'); child.stdin.end() } catch {}
      try { child.kill('SIGKILL') } catch {}
      finish({ exitCode: 2, code: code || 'USER_INTERRUPTED' })
    }
    const onInterrupt = () => interruptNow('USER_INTERRUPTED')
    signalTarget?.on?.('SIGINT', onInterrupt)
    signalTarget?.on?.('SIGTERM', onInterrupt)
    if (externalSignal) {
      if (externalSignal.aborted) { interruptNow('USER_INTERRUPTED'); return }
      externalSignal.addEventListener('abort', onInterrupt, { once: true })
    }

    const onData = (d) => {
      if (settled) return
      lineBuf += String(d)
      if (lineBuf.length > 1024 * 1024) { try { child.kill('SIGKILL') } catch {} ; finish({ exitCode: 1, code: 'CHILD_OUTPUT_LIMIT' }); return }
      let idx
      while ((idx = lineBuf.indexOf('\n')) >= 0) {
        const line = lineBuf.slice(0, idx).replace(/\r$/, '')
        lineBuf = lineBuf.slice(idx + 1)
        if (!startSent) {
          const m = /^PILOT_CHALLENGE=([a-f0-9]{32})$/.exec(line)
          if (!m) continue
          const startMsg = {
            type: 'start', token: channelToken, proof: computeWorkerProof(m[1], channelToken),
            job: {
              routeKey: target.routeKey,
              ...(target.routeKey.startsWith('huoshan/') ? { product: target.product } : {}),
              key: scrubSecret,
            },
          }
          try {
            child.stdin.write(JSON.stringify(startMsg) + '\n')
            startSent = true
          } catch {
            try { child.kill('SIGKILL') } catch {}
            finish({ exitCode: 1, code: 'STDIN_WRITE_FAILED' })
            return
          }
          continue
        }
        if (!gotResult && line.startsWith('PILOT_LIVE_RESULT=')) {
          try { rawResult = JSON.parse(line.slice('PILOT_LIVE_RESULT='.length)); gotResult = true } catch { rawResult = null }
        }
      }
    }

    child.stdout?.on('data', onData)
    child.stderr?.on('data', (d) => { errTail = (errTail + String(d)).slice(-65536) })
    child.on('error', () => { if (!settled) { try { child.kill('SIGKILL') } catch {} ; finish({ exitCode: 1, code: 'CHILD_SPAWN_ERROR' }) } })
    child.on('close', (code) => { if (!settled) finish({ exitCode: code === 0 ? 0 : 1, childExitCode: code ?? 1, code: 'CHILD_FAILED' }) })
    try { child.stdin?.on?.('error', () => {}) } catch {}

    startupTimer = setTimeout(() => {
      if (settled || startSent) return
      try { child.kill('SIGKILL') } catch {}
      finish({ exitCode: 1, code: 'CHILD_HANDSHAKE_TIMEOUT' })
    }, opts.startupTimeoutMs ?? 15000)
    totalTimer = setTimeout(() => {
      if (settled) return
      try { child.stdin.write(JSON.stringify({ type: 'abort' }) + '\n') } catch {}
      try { child.kill('SIGKILL') } catch {}
      finish({ exitCode: 1, code: 'CHILD_TIMEOUT' })
    }, opts.childTimeoutMs ?? 120000)
  })
}

export async function runPilotCli(options = {}) {
  const stdout = options.stdout ?? process.stdout
  const stderr = options.stderr ?? process.stderr
  let parsed
  try { parsed = parsePilotArgs(options.argv ?? process.argv.slice(2)) }
  catch (e) {
    const code = safeCode(e, 'INVALID_ARGUMENTS')
    stderr.write('阻断：' + code + '\n')
    return { exitCode: 2, code }
  }
  if (parsed.help) { stdout.write(usageText() + '\n'); return { exitCode: 0, code: 'HELP' } }
  // 固定安装锚点与固定许可账本，options 无法覆盖路径。
  return runPilotInteractive({
    target: parsed.target,
    ledgerDir: PILOT_FIXED_LEDGER_DIR, dshInstallDir: PILOT_FIXED_DSH_INSTALL_DIR, electronExe: PILOT_FIXED_ELECTRON_EXE,
    isInteractive: options.isInteractive, input: options.input, stdout, stderr,
    promptSecret: options.promptSecret, promptLine: options.promptLine, spawnImpl: options.spawnImpl,
    env: options.env, signalTarget: options.signalTarget, signal: options.signal,
  })
}

const invokedAsMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invokedAsMain) {
  runPilotCli().then(
    (r) => { process.exitCode = r.exitCode },
    (e) => { process.stderr.write('运行失败：' + safeCode(e, 'PILOT_CLI_FAILED') + '\n'); process.exitCode = 1 },
  )
}
