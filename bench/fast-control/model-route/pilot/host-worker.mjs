// 隔离宿主 worker：必须由 run-pilot 以 --pilot-child <64hex令牌> 启动，并完成挑战应答握手。
// 拒绝任意 stdin 直跑；账本目录与安装锚点固定为本许可常量；不输出堆栈或错误正文。
import crypto from 'node:crypto'
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'
import { runIsolatedPilotHost } from '../../../../fast-control/model-route/pilot/host-runner.mjs'
import { resolveRouteTarget } from '../../../../fast-control/model-route/pilot/plan.mjs'
import { PILOT_FIXED_DSH_INSTALL_DIR, PILOT_FIXED_LEDGER_DIR, WORKER_ERROR_WHITELIST } from '../../../../fast-control/model-route/pilot/contract.mjs'

const TOKEN_RE = /^[a-f0-9]{64}$/
const SAFE_CODE_RE = /^[A-Z][A-Z0-9_]{0,63}$/
const MAX_LINE_CHARS = 65536

export function validateWorkerArgs(args) {
  if (!Array.isArray(args) || args.length !== 2 || args[0] !== '--pilot-child' || !TOKEN_RE.test(args[1])) {
    const e = new Error('direct worker run forbidden'); e.code = 'DIRECT_WORKER_RUN_FORBIDDEN'; throw e
  }
  return { channelToken: args[1] }
}

export function computeWorkerProof(challenge, channelToken) {
  return crypto.createHash('sha256').update(`${challenge}:${channelToken}`, 'utf8').digest('hex')
}

function safeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length || !/^[a-f0-9]+$/.test(a) || !/^[a-f0-9]+$/.test(b)) return false
  return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'))
}

export function validateWorkerStartMessage(msg, challenge, channelToken) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.type !== 'start') {
    const e = new Error('handshake'); e.code = 'WORKER_HANDSHAKE_FAILED'; throw e
  }
  if (!safeEqualHex(msg.token, channelToken) || !safeEqualHex(msg.proof, computeWorkerProof(challenge, channelToken))) {
    const e = new Error('handshake'); e.code = 'WORKER_HANDSHAKE_FAILED'; throw e
  }
  const job = msg.job
  if (!job || typeof job !== 'object' || Array.isArray(job) || Object.keys(job).some((k) => !['routeKey', 'product', 'key'].includes(k))) {
    const e = new Error('job fields'); e.code = 'UNEXPECTED_JOB_FIELD'; throw e
  }
  const target = resolveRouteTarget(job.routeKey, String(job.routeKey).startsWith('huoshan/') ? { product: job.product } : {})
  if (typeof job.key !== 'string' || job.key.length === 0) {
    const e = new Error('missing key'); e.code = 'MISSING_OR_INVALID_KEY'; throw e
  }
  return { target, key: job.key }
}

function exitWithWorkerError(err) {
  const rawCode = typeof err?.code === 'string' && SAFE_CODE_RE.test(err.code) ? err.code : 'PILOT_WORKER_FAILED'
  const code = WORKER_ERROR_WHITELIST.has(rawCode) ? rawCode : 'PILOT_WORKER_FAILED'
  const exit2 = code !== 'PILOT_WORKER_FAILED'
  process.stderr.write(`PILOT_WORKER_ERROR=${code}\n`, () => process.exit(exit2 ? 2 : 1))
}

async function mainWorker() {
  const { channelToken } = validateWorkerArgs(process.argv.slice(2))
  const challenge = crypto.randomBytes(16).toString('hex')
  process.stdout.write(`PILOT_CHALLENGE=${challenge}\n`)

  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
  const it = rl[Symbol.asyncIterator]()
  let first
  try {
    const next = await it.next()
    if (next.done) { const e = new Error('eof'); e.code = 'WORKER_HANDSHAKE_FAILED'; throw e }
    first = next.value
  } catch (e) {
    if (!e.code) e.code = 'WORKER_HANDSHAKE_FAILED'
    throw e
  }
  let start
  try {
    const msg = JSON.parse(String(first).length <= MAX_LINE_CHARS ? String(first) : '')
    start = validateWorkerStartMessage(msg, challenge, channelToken)
  } catch (e) {
    if (e instanceof SyntaxError) { const x = new Error('json'); x.code = 'WORKER_HANDSHAKE_FAILED'; throw x }
    throw e
  }

  const ac = new AbortController()
  let finished = false
  const onAbortLine = async () => {
    try {
      for await (const line of it) {
        if (finished) return
        try { if (JSON.parse(String(line))?.type === 'abort') ac.abort() } catch {}
      }
      if (!finished) ac.abort()
    } catch {}
  }
  void onAbortLine()
  try {
    const summary = await runIsolatedPilotHost({
      dshInstallDir: PILOT_FIXED_DSH_INSTALL_DIR, target: start.target, key: start.key, ledgerDir: PILOT_FIXED_LEDGER_DIR, signal: ac.signal,
    })
    start.key = ''
    finished = true
    rl.close()
    process.stdout.write('PILOT_LIVE_RESULT=' + JSON.stringify(summary) + '\n', () => process.exit(0))
  } catch (e) {
    start.key = ''
    finished = true
    rl.close()
    throw e
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) mainWorker().catch(exitWithWorkerError)
