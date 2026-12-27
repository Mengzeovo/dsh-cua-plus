// Offline only. The working copy supplies the same harness for all arms; no installed tool is registered.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { trials } from '../accept031/receipt.mjs'
import { analyzeBatch } from '../e2e031/report.mjs'
import { skipHost } from '../forms-host/fixture.mjs'
import { split, summarize } from './stats.mjs'

const version = 'rc4-clock-2'
const groups = ['empty', 'small', 'clear', 'delayed']
const phases = ['cold', 'warmup', 'warm']
const timeout = 150000
const worker = fileURLToPath(new URL('../forms-host/trials.mjs', import.meta.url))

export function plan(rounds, ab) {
  assert.ok(Number.isSafeInteger(rounds) && rounds > 0)
  const arms = ['ptc', ab ? 'retained' : 'dedicated']
  const jobs = []
  for (let round = 1; round <= rounds; round++) {
    for (let i = 0; i < groups.length; i++) {
      const group = groups[(i + round - 1) % groups.length]
      for (const arm of arms) jobs.push({ arm, group, round })
    }
    arms.reverse()
  }
  return jobs
}

function request(group, id) {
  if (group === 'empty' || group === 'small') return { control: group }
  const scenario = group === 'clear' ? 'normal' : 'delayed'
  const { request } = trials(id).find(t => !t.branches && t.request.scenario === scenario)
  request.args.taskId = request.args.taskId.slice('trial-031-'.length)
  return request
}

function score(row, options) {
  const { sample, request } = row
  if (!sample) return { ...row, ok: false, reason: 'MISSING_SAMPLE', ms: null }
  let ms, receipt = null
  try {
    ms = split(sample.clock)
    assert.equal(ms.outer, sample.wallMs)
    assert.equal(sample.outerCalls, 1)
    assert.equal(sample.modelRequests, 0)
    assert.equal(sample.modelSessions, 0)
    assert.equal(sample.deliveryOffsetsMs.length, sample.calls.length)
    if (request.control) assert.equal(sample.calls.length, 0)
    else {
      const run = { taskId: request.args.taskId, mode: 'execution', events: sample.events, received: sample.received }
      receipt = analyzeBatch({ ...options.trace, runs: [run] }, version).runs[0]
    }
  } catch (error) {
    return { ...row, ok: false, ms: ms ?? null, reason: `INVALID_EVIDENCE: ${error.message}` }
  }
  const ok = sample.isError === false && (request.control ||
    (receipt.verified && sample.result?.outcome === 'verified' && sample.result.guardDisarmed))
  return { ...row, ok: Boolean(ok), ms, receipt, reason: ok ? null : receipt?.reason ?? sample.errorCode ?? 'EXECUTION_FAILURE' }
}

// Keep complete rows even on process timeout, crash or release failure. Never replay the worker.
export function capture(job, batchId) {
  assert.ok(!skipHost, skipHost || undefined)
  const { arm, group, round } = job
  assert.ok(['ptc', 'dedicated', 'retained'].includes(arm) && groups.includes(group))
  const mode = arm === 'dedicated' ? 'dedicated' : 'ptc'
  const cases = phases.map((_, i) => request(group, `${batchId}-${arm[0]}-${round}-${groups.indexOf(group)}-${i}`))
  const options = { diagnostic: true, deliveryTiming: true, stream: true, retained: arm === 'retained', trace: { batchId, version } }
  const electron = process.env.DSH_NODE_EXECUTABLE || process.env.DSH_ELECTRON_EXECUTABLE
  const start = performance.now()
  const child = spawnSync(electron, ['--expose-internals', worker, mode], {
    windowsHide: true, timeout, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
    input: JSON.stringify({ cases, options }), env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  })
  const workerMs = performance.now() - start
  const samples = []
  let release = null, error = child.error?.code ?? (child.status === 0 ? null : `WORKER_EXIT_${child.status}`)
  for (const line of (child.stdout ?? '').split(/\r?\n/).filter(Boolean)) {
    try {
      const record = JSON.parse(line)
      if (record.sample && !release) samples.push(record.sample)
      else if (record.release && !release) release = record.release
      else error ??= 'BAD_WORKER_RECORD'
    } catch { error ??= 'BAD_WORKER_JSON' }
  }
  if (samples.length !== phases.length || !Number.isFinite(release?.wallMs)) error ??= 'INCOMPLETE_WORKER'
  const rows = phases.map((phase, i) => score({ ...job, batchId, mode, phase, request: cases[i], sample: samples[i] ?? null }, options))
  const withReleaseMs = !error && rows.every(r => r.ms) ? rows.reduce((sum, row) => sum + row.ms.outer, release.wallMs) : null
  return { ...job, rows, workerMs, release, withReleaseMs, error }
}

const digest = path => createHash('sha256').update(readFileSync(path)).digest('hex')

function pins() {
  const files = ['run.mjs', 'stats.mjs', 'probes.mjs', '../forms-host/harness.mjs', '../forms-host/trials.mjs',
    '../forms-host/window.mjs', '../accept031/receipt.mjs', '../e2e031/receipt.mjs', '../e2e031/report.mjs',
    '../../../fast-control/forms/plugin.mjs', '../../../fast-control/forms/task.mjs', '../../../fast-control/forms/safety.mjs']
  return Object.fromEntries(files.map(file => [file, digest(new URL(file, import.meta.url))]))
}

if (import.meta.main) {
  const [directory, count, flag, ...extra] = process.argv.slice(2)
  assert.ok(directory && !extra.length && (flag == null || flag === '--ab'), 'run.mjs NEW_OUTPUT_DIR ROUNDS [--ab]')
  assert.ok(!skipHost, skipHost || undefined)
  const rounds = Number(count), ab = flag === '--ab'
  const schedule = plan(rounds, ab)
  const arms = [...new Set(schedule.map(job => job.arm))]
  const batchId = randomUUID().slice(0, 8)
  mkdirSync(directory) // fail on reuse
  const write = (name, data) => writeFileSync(join(directory, name), JSON.stringify(data, null, 2) + '\n', { flag: 'wx' })
  const append = (name, data) => appendFileSync(join(directory, name), JSON.stringify(data) + '\n')
  const source = pins()
  write('plan.json', { version, batchId, rounds, ab, phases, timeout, node: process.versions.node, source, schedule })
  const jobs = []
  for (const job of schedule) {
    const { rows, ...worker } = capture(job, batchId)
    for (const row of rows) append('samples.jsonl', row)
    append('workers.jsonl', { ...worker, batchId })
    jobs.push({ ...worker, rows })
  }
  assert.deepEqual(pins(), source, 'source changed during diagnostic run')
  const failed = jobs.filter(j => j.error || j.rows.some(r => !r.ok)).length
  const hashes = Object.fromEntries(['plan.json', 'samples.jsonl', 'workers.jsonl'].map(name => [name, digest(join(directory, name))]))
  const counts = { version, batchId, arms,
    processes: jobs.length, attempts: jobs.length * phases.length, failedProcesses: failed }
  write('summary.json', { ...counts, hashes, ...summarize(jobs, ab ? arms : null) })
  console.log(JSON.stringify(counts))
  if (failed) process.exitCode = 1
}
