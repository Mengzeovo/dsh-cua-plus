// One cold, offline, already-registered form. No desktop, credentials, or model requests.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createRequire, registerHooks } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { trials } from '../accept031/receipt.mjs'
import { analyzeBatch } from '../e2e031/report.mjs'
import { split } from './stats.mjs'

// Delay only delivery of an actual exit acknowledgement in this disposable rc.4 worker.
// Never delay termination, change the timeout or release the real process after return.
function lagExitNotification() {
  const host = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'))
  const runtime = pathToFileURL(host.resolve('@deepseek-ai/dsh-ptc-runtime-node')).href
  registerHooks({ load(url, context, next) {
    const loaded = next(url, context)
    if (url !== runtime) return loaded
    const source = Buffer.from(loaded.source).toString('utf8')
    const anchor = 'handle.stderr?.resume();'
    assert.equal(source.split(anchor).length, 2)
    const delay = `
      const actual = handle;
      handle = { stdout: actual.stdout, stderr: actual.stderr, done: actual.done, async waitForExit() {
        await actual.waitForExit();
        latencyMark('lag.start');
        await new Promise(resolve => setTimeout(resolve, 2100));
        latencyMark('lag.end');
      } };`
    return { ...loaded, source: source.replace(anchor, anchor + delay) }
  } })
}

const [arm, flag, child] = process.argv.slice(2)
const injected = flag === '--lag-exit'
if (child === '--worker') {
  assert.ok(process.versions.electron && !process.type)
  if (injected) lagExitNotification()
  await import('../forms-host/trials.mjs')
} else {
  assert.ok(['dedicated', 'retained', 'ptc'].includes(arm) && !child && (!flag || injected),
    'node repro031.mjs dedicated|retained|ptc [--lag-exit]')
  const trace = { batchId: randomUUID().slice(0, 8), version: 'tail-031' }
  const [{ request }] = trials(trace.batchId)
  request.args.taskId = request.args.taskId.slice('trial-031-'.length) // Same execution ID as run.mjs and judgeReceipt.
  const options = { diagnostic: true, deliveryTiming: true, retained: arm === 'retained', trace }
  const start = performance.now()
  const run = spawnSync(process.env.DSH_NODE_EXECUTABLE, [
    '--expose-internals', fileURLToPath(import.meta.url), arm, flag ?? '--natural', '--worker',
  ], { input: JSON.stringify({ cases: [request], options }), encoding: 'utf8', windowsHide: true,
    timeout: 60000, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } })
  const workerMs = performance.now() - start
  assert.equal(run.status, 0, [run.error, run.stderr].join('\n'))
  const [sample] = JSON.parse(run.stdout)
  const { release, clock, received, events } = sample
  const [receipt] = analyzeBatch({ ...trace, runs: [{ taskId: request.args.taskId, mode: 'execution', received, events }] }, trace.version).runs
  const ms = split(clock)
  const exit = arm === 'ptc' ? clock : release
  const at = kind => exit.marks.find(m => m.kind === kind)?.at
  const exitWaitMs = at('terminate.drain') - at('terminate.wait')
  const ok = receipt.verified && sample.result?.outcome === 'verified' && sample.result.guardDisarmed && !sample.isError
  console.log(JSON.stringify({ arm, injected, request, sample, receipt, ok, ms, exitWaitMs, workerMs,
    withReleaseMs: ms.outer + release.wallMs }))
  assert.ok(Number.isFinite(exitWaitMs))
  if (injected) {
    assert.ok(at('terminate.wait') <= at('lag.start') && at('lag.end') <= at('terminate.drain'))
    assert.ok(at('lag.end') - at('lag.start') >= 2000)
  }
  assert.ok(ok, receipt.reason || sample.result?.reason)
}
