// 订阅小样本隔离宿主工作进程：由 run-pilot.mjs 在 ELECTRON_RUN_AS_NODE=1 下拉起。
// 仅从 stdin 管道接收一次性 JSON（含临时订阅 Key），Key 只进入内存 launchEnvironment 快照，绝不落盘或写日志。
import { runIsolatedPilotHost } from '../../../../fast-control/model-route/pilot/host-runner.mjs'
import { resolveRouteTarget } from '../../../../fast-control/model-route/pilot/plan.mjs'

const MAX_STDIN_BYTES = 65536
const SAFE_CODE_RE = /^[A-Z][A-Z0-9_]{0,63}$/
const EXIT2_CODES = new Set([
  'MISSING_OR_INVALID_KEY', 'INVALID_ROUTE_TARGET', 'INVALID_LEDGER_DIR', 'INVALID_DSH_INSTALL', 'DSH_VERSION_MISMATCH',
  'ELECTRON_NODE_REQUIRED', 'INVALID_JOB_INPUT', 'JOB_TOO_LARGE', 'ROUTE_NOT_IN_PLAN', 'ENDPOINT_OVERRIDE_FORBIDDEN',
  'EFFORT_NOT_ALLOWED', 'INVALID_PRODUCT', 'PRODUCT_NOT_SUPPORTED', 'LEDGER_LOCKED', 'LEDGER_CORRUPT', 'LEDGER_PERMIT_MISMATCH',
  'LEDGER_CONFIG_MISMATCH',
])

async function readStdinBounded() {
  const chunks = []
  let size = 0
  for await (const chunk of process.stdin) {
    size += chunk.length
    if (size > MAX_STDIN_BYTES) { const e = new Error('job too large'); e.code = 'JOB_TOO_LARGE'; throw e }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

const main = async () => {
  const raw = await readStdinBounded()
  let job
  try { job = JSON.parse(raw) } catch { const e = new Error('bad json'); e.code = 'INVALID_JOB_INPUT'; throw e }
  if (!job || typeof job !== 'object' || Array.isArray(job)) { const e = new Error('bad job'); e.code = 'INVALID_JOB_INPUT'; throw e }
  const target = resolveRouteTarget(job.routeKey, String(job.routeKey).startsWith('huoshan/') ? { product: job.product } : {})
  try {
    const summary = await runIsolatedPilotHost({
      dshInstallDir: job.dshInstallDir, target, key: job.key, ledgerDir: job.ledgerDir,
    })
    job.key = ''
    process.stdout.write('PILOT_LIVE_RESULT=' + JSON.stringify(summary) + '\n', () => process.exit(0))
  } catch (e) {
    job.key = ''
    throw e
  }
}

main().catch((e) => {
  const code = typeof e?.code === 'string' && SAFE_CODE_RE.test(e.code) ? e.code : 'PILOT_WORKER_FAILED'
  process.stderr.write('PILOT_WORKER_ERROR=' + code + '\n', () => process.exit(EXIT2_CODES.has(code) ? 2 : 1))
})
