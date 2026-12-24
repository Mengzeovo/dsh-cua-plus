// 用户本机交互终端入口：按提供方一次遮蔽读取临时订阅 Key（仅内存），经 stdin 管道交给隔离 rc.4 子进程。
// 不在命令行、process.env、配置、日志或文件中传递 Key；非交互、无 Key、账本满额或策略/配额预检不过均在出网前阻断。
import path from 'node:path'
import readline from 'node:readline'
import { spawn as nodeSpawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { openPilotLedger } from '../../../../fast-control/model-route/pilot/ledger.mjs'
import { PILOT_LIMITS, PILOT_PERMIT_ID, PILOT_ROUTE_KEYS, resolveRouteTarget, slotStepId } from '../../../../fast-control/model-route/pilot/plan.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
export const DEFAULT_DSH_INSTALL_DIR = 'E:/DeepseekHarness/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh'
export const DEFAULT_ELECTRON_EXE = 'E:/DeepseekHarness/DeepSeek Harness.exe'
const SAFE_CODE_RE = /^[A-Z][A-Z0-9_]{0,63}$/
const SAFE_ENV_KEYS = ['PATH', 'SystemRoot', 'WINDIR', 'SystemDrive', 'TEMP', 'TMP', 'USERPROFILE', 'COMSPEC']

export class PilotCliError extends Error {
  constructor(code, message = code) { super(message); this.name = 'PilotCliError'; this.code = code }
}
const fail = (code, msg) => { throw new PilotCliError(code, msg) }

export function usageText() {
  return [
    '用法（必须在您本机的交互终端 PowerShell / Windows Terminal 中直接运行；禁止管道、重定向或 CI 非交互环境）：',
    '  node bench/fast-control/model-route/pilot/run-pilot.mjs --provider huoshan --ledger-dir D:/pilot-ledger [--product coding|agent-plan]',
    '  node bench/fast-control/model-route/pilot/run-pilot.mjs --provider kimi-coding --ledger-dir D:/pilot-ledger',
    '',
    '说明：',
    '  - 每次运行只测一家提供方的一个模型（low 档、固定短合成候选、无工具、零重试）；不会跨提供方重用 Key。',
    '  - 运行后在终端遮蔽输入该提供方的临时订阅 Key，并输入 y 确认后才会向该订阅端点发送 HTTPS 请求。',
    '  - Key 不落命令行、环境变量、配置、文件或日志，仅经内存与 stdin 管道传给本机隔离 rc.4 子进程。',
    '  - 持久账本（--ledger-dir 绝对路径）限制每模型 ≤3 次、两模型合计 ≤6 次；已预留槽位遇失败/超时/取消不退还、不补发。',
    '  - 火山默认 --product coding（https://ark.cn-beijing.volces.com/api/coding/v3）；显式 --product agent-plan 才走',
    '    https://ark.cn-beijing.volces.com/api/plan/v3。绝不自动探测或回退，也绝不走普通按量 API 或 Kimi 普通 API。',
    '  - 退出码：0 已执行（或 --help；逐步结果见输出 JSON）；2 门禁阻断未执行（非交互/无 Key/取消确认/满额/锁冲突等）；1 子进程异常或超时。',
  ].join('\n')
}

export function parsePilotArgs(argv) {
  if (!Array.isArray(argv)) fail('INVALID_ARGUMENTS')
  const seen = new Set()
  const values = {}
  const flagMap = {
    '--provider': 'provider', '--product': 'product', '--ledger-dir': 'ledgerDir',
    '--dsh-install-dir': 'dshInstallDir', '--electron-exe': 'electronExe',
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--help' || a === '-h') { values.help = true; continue }
    if (/^--(key|api[-_]?key|token|secret|password)(=|$)/i.test(a)) fail('KEY_ARGUMENT_FORBIDDEN', '禁止在命令行传入 Key')
    if (!Object.hasOwn(flagMap, a)) fail('UNKNOWN_ARGUMENT', '不支持的参数')
    const field = flagMap[a]
    if (field === 'provider' && values.provider !== undefined) fail('DUPLICATE_PROVIDER', '一次只能指定一个提供方')
    if (seen.has(field)) fail('DUPLICATE_ARGUMENT', '重复参数')
    seen.add(field)
    const v = argv[i + 1]
    if (v === undefined || v.startsWith('--')) fail('MISSING_FLAG_VALUE', '参数缺少值')
    i += 1
    values[field] = v
  }
  if (values.help) return { help: true }
  if (!values.provider) fail('ROUTE_NOT_IN_PLAN', '必须指定 --provider huoshan 或 kimi-coding')
  const routeKeyByProvider = {
    huoshan: 'huoshan/deepseek-v4.1-flash-1214',
    'kimi-coding': 'kimi-coding/k3.2-flash',
  }
  const routeKey = routeKeyByProvider[values.provider]
  if (!routeKey) fail('ROUTE_NOT_IN_PLAN', 'provider 只能是 huoshan 或 kimi-coding')
  const target = resolveRouteTarget(routeKey, values.product !== undefined ? { product: values.product } : {})
  if (!values.ledgerDir) fail('LEDGER_DIR_REQUIRED', '必须显式提供 --ledger-dir 绝对路径')
  if (!path.isAbsolute(values.ledgerDir)) fail('INVALID_LEDGER_DIR', '--ledger-dir 必须是绝对路径')
  const dshInstallDir = values.dshInstallDir ?? DEFAULT_DSH_INSTALL_DIR
  const electronExe = values.electronExe ?? DEFAULT_ELECTRON_EXE
  if (!path.isAbsolute(dshInstallDir) || !path.isAbsolute(electronExe)) fail('INVALID_PATH', '安装锚点必须是绝对路径')
  return { help: false, target, routeKey, ledgerDir: values.ledgerDir, dshInstallDir, electronExe }
}

function promptMaskedTTY(input, output, label) {
  return new Promise((resolve, reject) => {
    output.write(label)
    const chars = []
    let done = false
    const cleanup = () => {
      if (done) return
      done = true
      input.off('keypress', onKey)
      try { if (input.isTTY && typeof input.setRawMode === 'function') input.setRawMode(false) } catch {}
      try { input.pause() } catch {}
    }
    const onKey = (str, key) => {
      if ((key && key.ctrl && key.name === 'c') || str === '\u0003') {
        cleanup()
        output.write('\n')
        reject(new PilotCliError('KEY_INPUT_CANCELLED', '用户取消输入'))
        return
      }
      if ((key && (key.name === 'return' || key.name === 'enter')) || str === '\r' || str === '\n') {
        cleanup()
        output.write('\n')
        resolve(chars.join(''))
        return
      }
      if ((key && key.name === 'backspace') || str === '\x7f' || str === '\b') {
        if (chars.length > 0) { chars.pop(); output.write('\b \b') }
        return
      }
      if (typeof str === 'string' && str.length === 1 && str.charCodeAt(0) >= 33 && str.charCodeAt(0) <= 126) {
        chars.push(str)
        output.write('*')
      }
    }
    readline.emitKeypressEvents(input)
    try { if (input.isTTY) input.setRawMode(true) } catch {}
    input.resume()
    input.on('keypress', onKey)
  })
}

function askLine(input, output, question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input, output })
    rl.question(question, (answer) => { rl.close(); resolve(answer) })
  })
}

function safeErrorCode(e, fallback) {
  return typeof e?.code === 'string' && SAFE_CODE_RE.test(e.code) ? e.code : fallback
}

function scrubText(text, key) {
  let s = String(text ?? '')
  if (typeof key === 'string' && key.length > 0) s = s.split(key).join('[已脱敏密钥]')
  s = s.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{4,}/gi, 'Bearer [已脱敏凭据]')
  return s
}

export async function runPilotCli(options = {}) {
  const argv = options.argv ?? process.argv.slice(2)
  const stdout = options.stdout ?? process.stdout
  const stderr = options.stderr ?? process.stderr
  const env = options.env ?? process.env
  const spawnImpl = options.spawnImpl ?? nodeSpawn
  const isInteractive = options.isInteractive ?? (Boolean(process.stdin.isTTY) && Boolean(process.stdout.isTTY))
  const promptSecret = options.promptSecret ?? ((label) => promptMaskedTTY(process.stdin, process.stdout, label))
  const promptLine = options.promptLine ?? ((q) => askLine(process.stdin, process.stdout, q))
  const childTimeoutMs = options.childTimeoutMs ?? 120000

  let parsed
  try {
    parsed = parsePilotArgs(argv)
  } catch (e) {
    const code = safeErrorCode(e, 'INVALID_ARGUMENTS')
    stderr.write('阻断：' + code + '（详情见 --help；绝不接受命令行携带 Key）\n')
    return { exitCode: 2, code }
  }
  if (parsed.help) {
    stdout.write(usageText() + '\n')
    return { exitCode: 0, code: 'HELP' }
  }
  if (!isInteractive) {
    stderr.write('阻断：NON_INTERACTIVE_BLOCKED —— 必须在您本机的交互式终端中运行，禁止管道/重定向/CI 非交互调用，未读取 Key、零请求。\n')
    return { exitCode: 2, code: 'NON_INTERACTIVE_BLOCKED' }
  }

  const { target, ledgerDir, dshInstallDir, electronExe } = parsed
  const pendingSlots = []
  try {
    const ledger = openPilotLedger({
      ledgerDir, permitId: PILOT_PERMIT_ID, routeKeys: [...PILOT_ROUTE_KEYS],
      maxPerRoute: PILOT_LIMITS.maxPerRoute, maxTotalCalls: PILOT_LIMITS.maxTotalCalls,
    })
    try {
      if (ledger.isHalted()) fail('LEDGER_HALTED', '账本已熔断')
      for (let s = 0; s < 3; s++) if (!ledger.hasStep(slotStepId(target.routeKey, s))) pendingSlots.push(s)
    } finally {
      ledger.close()
    }
  } catch (e) {
    const code = safeErrorCode(e, 'LEDGER_PREFLIGHT_FAILED')
    const extra = code === 'LEDGER_LOCKED' ? '（存在活动锁或未清理的陈旧锁；请确认无运行中的进程并人工核实后处理 .pilot-lock，本工具绝不自动删锁）' : ''
    stderr.write('阻断：' + code + extra + '\n')
    return { exitCode: 2, code }
  }
  if (pendingSlots.length === 0) {
    stderr.write('阻断：ROUTE_SLOTS_EXHAUSTED —— 该模型 3 个预登记槽位均已记录（切换产品或重开也不重放），未提示输入 Key、零请求。\n')
    return { exitCode: 2, code: 'ROUTE_SLOTS_EXHAUSTED' }
  }

  let key = ''
  try {
    key = await promptSecret(`请输入 ${target.provider} 的临时订阅 Key（输入以 * 遮蔽，不回显明文，仅本次内存使用）：`)
    if (typeof key !== 'string' || key.trim().length === 0) fail('MISSING_KEY', '未输入临时订阅 Key')
    if (key.length > PILOT_LIMITS.maxKeyChars || !/^[\x21-\x7e]+$/.test(key)) fail('INVALID_KEY_FORMAT', 'Key 含空白或非法字符')
  } catch (e) {
    key = ''
    const code = safeErrorCode(e, 'KEY_INPUT_FAILED')
    stderr.write('阻断：' + code + '，未发送任何请求。\n')
    return { exitCode: 2, code }
  }

  let confirm = ''
  try {
    confirm = await promptLine(`确认仅向 ${target.baseURL} 发送剩余最多 ${pendingSlots.length} 次合成判断（模型 ${target.model}，low，零重试，失败/取消也占名额）？输入 y 确认：`)
  } catch {
    key = ''
    stderr.write('阻断：CONFIRM_INPUT_FAILED，零请求。\n')
    return { exitCode: 2, code: 'CONFIRM_INPUT_FAILED' }
  }
  if (String(confirm).trim().toLowerCase() !== 'y') {
    key = ''
    stderr.write('已取消（ABORTED_BY_USER）：用户未确认，零请求。\n')
    return { exitCode: 2, code: 'ABORTED_BY_USER' }
  }

  const childEnv = { ELECTRON_RUN_AS_NODE: '1' }
  for (const k of SAFE_ENV_KEYS) if (typeof env?.[k] === 'string') childEnv[k] = env[k]
  const childArgs = ['--expose-internals', path.join(here, 'host-worker.mjs')]
  const scrubKey = key
  let payloadText = JSON.stringify({ routeKey: target.routeKey, product: target.product, key, ledgerDir, dshInstallDir })
  key = ''

  return await new Promise((resolve) => {
    let child
    try {
      child = spawnImpl(electronExe, childArgs, { cwd: path.resolve(here, '..', '..', '..', '..'), env: childEnv, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    } catch {
      stderr.write('失败：SPAWN_FAILED\n')
      resolve({ exitCode: 1, code: 'SPAWN_FAILED' })
      return
    }
    let outBuf = ''
    let errBuf = ''
    let settled = false
    let timer = null
    const finish = (res, scrubKey) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      const cleanOut = scrubText(outBuf, scrubKey)
      const cleanErr = scrubText(errBuf, scrubKey)
      outBuf = ''
      errBuf = ''
      payloadText = ''
      if (cleanErr.trim()) stderr.write(cleanErr)
      if (res.exitCode === 0) {
        const line = cleanOut.split(/\r?\n/).find((l) => l.startsWith('PILOT_LIVE_RESULT='))
        let summary = null
        if (line) { try { summary = JSON.parse(line.slice('PILOT_LIVE_RESULT='.length)) } catch { summary = null } }
        if (summary) {
          stdout.write(`执行完成：路线 ${summary.routeKey}，模型派发 HTTP 次数 ${summary.httpAttemptsTotal}，该路线累计已用名额 ${summary.routeCountAfter}，全部路线累计 ${summary.totalAdmittedAfter}。\n`)
          stdout.write(JSON.stringify(summary, null, 2) + '\n')
          resolve({ exitCode: 0, code: 'EXECUTED', summary })
          return
        }
      }
      if (res.exitCode === 0 && cleanOut.trim()) stdout.write(cleanOut)
      stderr.write('子进程未完成有效交付：' + res.code + '\n')
      resolve(res)
    }
    timer = setTimeout(() => {
      try { child.kill() } catch {}
      finish({ exitCode: 1, code: 'CHILD_TIMEOUT' }, scrubKey)
    }, childTimeoutMs)
    child.stdout?.on('data', (d) => { outBuf += String(d); if (outBuf.length > 8 * 1024 * 1024) outBuf = outBuf.slice(-4 * 1024 * 1024) })
    child.stderr?.on('data', (d) => { errBuf += String(d); if (errBuf.length > 4 * 1024 * 1024) errBuf = errBuf.slice(-2 * 1024 * 1024) })
    child.on('error', () => { finish({ exitCode: 1, code: 'CHILD_SPAWN_ERROR' }, scrubKey) })
    child.on('close', (code) => {
      if (code === 0) finish({ exitCode: 0, code: 'EXECUTED' }, scrubKey)
      else finish({ exitCode: 1, code: 'CHILD_FAILED', childExitCode: code }, scrubKey)
    })
    try {
      child.stdin?.on?.('error', () => {})
      child.stdin.write(payloadText)
      child.stdin.end()
    } catch {
      finish({ exitCode: 1, code: 'STDIN_WRITE_FAILED' }, scrubKey)
    }
  })
}

const invokedAsMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invokedAsMain) {
  runPilotCli().then(
    (r) => { process.exitCode = r.exitCode },
    (e) => { process.stderr.write('运行失败：' + safeErrorCode(e, 'PILOT_CLI_FAILED') + '\n'); process.exitCode = 1 },
  )
}
