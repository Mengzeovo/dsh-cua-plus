// Serial offline envelope decomposition bench. Run from checkout root:
//   node bench/fast-control/latency031/envelope/run.mjs NEW_OUTPUT_DIR [--smoke]
//   [--rounds 3] [--blocks 2] [--copies 2] [--modes ptc,dedicated] [--retained true]
// Only in-memory synthetic receivers; uses current DSH_INSTALL_DIR / DSH_NODE_EXECUTABLE offline anchors.
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { checkReceipt, trials } from '../../accept031/receipt.mjs'
import { analyzeRun } from './decompose.mjs'

export function buildPlan({ blocks = 2, rounds = 3, copies = 2, modes = ['ptc', 'dedicated'] } = {}) {
  assert.ok(Number.isSafeInteger(blocks) && blocks > 0 && Number.isSafeInteger(rounds) && rounds > 0 && Number.isSafeInteger(copies) && copies > 0)
  assert.ok(modes.length && modes.every(m => m === 'ptc' || m === 'dedicated'))
  const jobs = []
  for (let block = 1; block <= blocks; block++) {
    for (let round = 1; round <= rounds; round++) {
      for (const mode of (block + round) % 2 ? [...modes].reverse() : modes) {
        const copyOrder = (block + round) % 2 ? [...Array(copies).keys()].reverse() : [...Array(copies).keys()]
        for (const copy of copyOrder) {
          const id = 'env-' + block + '-' + round + '-' + mode[0] + '-' + copy + '-'
          const keys = ['clear', 'delayed-receipt', 'one', 'two', 'late-value', 'off', 'score-false', 'deny', 'cancel', 'stale']
          const at = [0, 3, 1, 2, 0, 2, 2, 5, 7, 10]
          const cases = keys.map((key, i) => {
            const item = trials(id + i + '-')[at[i]]
            item.key = key
            if (key === 'off') {
              delete item.request.args.route
              item.expected = { outcome: 'handoff', edits: 0, confirm: false }
            }
            if (key === 'late-value') item.request.scenario = key
            if (key === 'score-false') item.request.admitted04 = false
            return item
          })
          const n = (block - 1) * rounds + round - 1
          const tasks = [...['cold', 'warmup'].map(key => ({ key, ...structuredClone(trials(id + key + '-')[0]) })), ...cases.slice(n % cases.length), ...cases.slice(0, n % cases.length)]
          jobs.push({ index: jobs.length, block, round, mode, copy, tasks })
        }
      }
    }
  }
  return jobs
}

function runWorker(job, { root, electron, workerPath, retained }) {
  return new Promise(resolveJob => {
    const cases = job.tasks.map(t => ({ ...t.request, captureReadback: true }))
    const options = { diagnostic: true, retained, stream: true }
    const marksFile = `worker-${String(job.index).padStart(2, '0')}.marks.json`
    const marksPath = join(root, marksFile)
    const timeOrigin = performance.timeOrigin
    const spawnCallAt = performance.now()
    let spawnEventAt = null, firstStdoutAt = null, lastStdoutAt = null, firstStderrAt = null, lastStderrAt = null, exitAt = null, closeAt = null
    let stdout = '', stderr = '', status = null, signal = null, spawnError = null, timedOut = false
    const child = spawn(electron, ['--expose-internals', workerPath, job.mode], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', ENVELOPE_MARKS_PATH: marksPath },
      windowsHide: true, timeout: 150000,
    })
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.on('spawn', () => { spawnEventAt = performance.now() })
    child.stdout.on('data', chunk => { const now = performance.now(); if (firstStdoutAt === null) firstStdoutAt = now; lastStdoutAt = now; stdout += chunk.toString('utf8') })
    child.stderr.on('data', chunk => { const now = performance.now(); if (firstStderrAt === null) firstStderrAt = now; lastStderrAt = now; stderr += chunk.toString('utf8') })
    child.on('error', err => { spawnError = err.message })
    child.on('exit', (code, sig) => { exitAt = performance.now(); status = code; signal = sig; if (sig) timedOut = true })
    child.on('close', (code, sig) => {
      closeAt = performance.now()
      if (status === null) status = code
      let release = null, error = spawnError
      const samples = []
      for (const line of stdout.trim().split('\n').filter(Boolean)) {
        try {
          const row = JSON.parse(line)
          if (row.phase === 'entry') continue
          if (row.sample) samples.push(row.sample)
          else if (row.release && !release) release = row.release
          else error = 'MALFORMED_WORKER_OUTPUT'
        } catch { error = 'MALFORMED_WORKER_OUTPUT' }
      }
      const workerMs = closeAt - spawnCallAt
      const parentTiming = { timeOrigin, spawnCallAt, spawnEventAt, firstStdoutAt, lastStdoutAt, firstStderrAt, lastStderrAt, exitAt, closeAt, exitEventToCloseMs: exitAt != null ? closeAt - exitAt : null }
      const raw = {
        index: job.index, mode: job.mode, block: job.block, round: job.round, copy: job.copy,
        status, signal, timedOut, workerMs, samples, release, stderr: stderr.slice(0, 20000), error, marksFile, parentTiming,
        tasks: job.tasks.map(t => t.key || (t.request?.scenario === 'delayed-receipt' ? 'delayed-receipt' : 'case')),
      }
      appendFileSync(join(root, 'workers.jsonl'), JSON.stringify(raw) + '\n')
      resolveJob(raw)
    })
    child.stdin.on('error', () => {})
    child.stdin.end(JSON.stringify({ options, cases }))
  })
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const root = args[0]
  assert.ok(root, 'Usage: node run.mjs NEW_OUTPUT_DIR [--smoke] [--rounds N] [--blocks N] [--copies N] [--modes ptc,dedicated] [--retained true|false]')
  const opts = { blocks: 2, rounds: 3, copies: 2, modes: ['ptc', 'dedicated'], retained: true }
  for (let i = 1; i < args.length; i++) {
    const flag = args[i]
    if (flag === '--smoke') Object.assign(opts, { blocks: 1, rounds: 1, copies: 1 })
    else if (flag === '--rounds') opts.rounds = Number(args[++i])
    else if (flag === '--blocks') opts.blocks = Number(args[++i])
    else if (flag === '--copies') opts.copies = Number(args[++i])
    else if (flag === '--modes') opts.modes = args[++i].split(',')
    else if (flag === '--retained') opts.retained = args[++i] !== 'false'
    else throw new Error('Unknown flag: ' + flag)
  }
  const electron = process.env.DSH_NODE_EXECUTABLE || process.env.DSH_ELECTRON_EXECUTABLE
  assert.ok(electron && process.env.DSH_INSTALL_DIR, 'Need DSH_NODE_EXECUTABLE and DSH_INSTALL_DIR offline anchors')
  assert.ok(!existsSync(root), 'Refuse to overwrite existing output directory: ' + root)
  mkdirSync(root, { recursive: true })

  const git = (...a) => execFileSync('git', a, { encoding: 'utf8' }).trim()
  const sha = p => createHash('sha256').update(readFileSync(p)).digest('hex')
  const benchFiles = [
    'bench/fast-control/forms-host/trials.mjs',
    'bench/fast-control/forms-host/harness.mjs',
    'bench/fast-control/forms-host/offline-version.mjs',
    'bench/fast-control/latency031/probes.mjs',
    'bench/fast-control/latency031/envelope/instrument.mjs',
    'bench/fast-control/latency031/envelope/worker.mjs',
    'bench/fast-control/latency031/envelope/decompose.mjs',
    'bench/fast-control/latency031/envelope/run.mjs',
    'fast-control/forms/plugin.mjs',
    'fast-control/forms/safety.mjs',
    'fast-control/forms/host-dispatch.mjs',
    'fast-control/forms/task.mjs',
  ]
  const plan = buildPlan(opts)
  const manifest = {
    batchId: randomUUID(),
    head: git('rev-parse', 'HEAD'),
    branch: git('branch', '--show-current'),
    dirty: git('status', '--short', '--', 'fast-control', 'bench/fast-control'),
    node: process.version,
    dshInstallDir: process.env.DSH_INSTALL_DIR,
    options: { diagnostic: true, retained: opts.retained, stream: true },
    planConfig: { blocks: opts.blocks, rounds: opts.rounds, copies: opts.copies, modes: opts.modes },
    pins: Object.fromEntries(benchFiles.map(f => [f, sha(f)])),
    taskCounts: plan.map(j => j.tasks.length),
  }
  writeFileSync(join(root, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' })

  const workerPath = resolve('bench/fast-control/latency031/envelope/worker.mjs')
  for (const job of plan) {
    const raw = await runWorker(job, { root, electron, workerPath, retained: opts.retained })
    // Persist before judging; fail closed on receiver drift, never repeat a worker.
    assert.equal(raw.status, 0, raw.error ?? raw.stderr)
    assert.equal(raw.samples.length, job.tasks.length)
    for (const [i, task] of job.tasks.entries()) {
      const sample = raw.samples[i]
      checkReceipt(task, sample.received)
      if (task.key === 'cancel') assert.equal(sample.isError, true)
      else assert.equal(sample.result?.outcome, task.expected.outcome, task.key)
    }
    const calls = raw.samples.reduce((s, x) => s + x.wallMs, 0)
    console.log(job.block, job.round, job.mode, job.copy, 'status=' + raw.status, 'n=' + raw.samples.length + '/' + job.tasks.length,
      'worker=' + raw.workerMs.toFixed(1), 'overhead=' + (raw.release ? (raw.workerMs - calls - raw.release.wallMs).toFixed(1) : 'null'),
      'release=' + (raw.release?.wallMs?.toFixed(1) ?? 'null'), raw.error || '')
  }

  const analysis = analyzeRun(root)
  writeFileSync(join(root, 'envelope-summary.json'), JSON.stringify(analysis, null, 2) + '\n', { flag: 'wx' })
  const s = analysis.summary
  console.log(JSON.stringify({
    workers: s.workerCount, complete: s.completeCount, verified: s.verifiedSamples + '/' + s.sampleTotal,
    workerMs: s.workerMs, overhead: s.overhead, rounds: s.rounds, worst: s.worstOverhead.slice(0, 3).map(w => ({ block: w.block, round: w.round, mode: w.mode, overhead: w.overhead, topLeaves: w.topLeaves })),
  }, null, 2))
  const failed = analysis.workers.some(w => w.status !== 0 || w.error || w.sampleCount !== 12 || !w.complete)
  if (failed) process.exitCode = 1
}
