// node bench/fast-control/wait/measure.mjs <9ba84d8 archive root>
// Synthetic timing only. Use ../forms/measure.mjs for wall-clock measurements.
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createFormRunner as current } from '../../../fast-control/forms/task.mjs'
import { trial } from './trial.mjs'

assert.ok(process.argv[2], 'supply the baseline archive root')
const { createFormRunner: base } = await import(pathToFileURL(resolve(process.argv[2], 'fast-control/forms/task.mjs')))
assert.notEqual(base, current, 'baseline must be separate')

// Same warmup and alternation as forms/measure; also isolate the 50 ms threshold and both stop paths.
const cases = [[0, 0], [10, 0], [0, 10], [0, 49], [0, 50], [0, 51], [60, 60],
  [250, 0], [0, 250], [3000, 0], [0, 3000], [0, Infinity, 2000], [0, Infinity, 15000]]
let serial = 0
async function sample(create, config) {
  const id = String(++serial).padStart(4, '0')
  const t = await trial(create, config, id)
  const { result: r, readsAt, writes, received, checks, readBytes, waitMs } = t
  const missing = config.receiptMs === Infinity
  const expected = missing ? config.timeoutMs === 2000 ? 'TIMEOUT' : 'OBSERVATION_LIMIT' : 'OK'
  const ok = r.reason === expected && r.outcome === (missing ? 'unknown' : 'verified') &&
    received === 'case-' + id && writes.join(',') === 'setValue,invoke' && r.writes === 2 &&
    r.guardDisarmed && r.verifiedSteps === (missing ? 1 : 2) && r.modelCalls === 0 &&
    r.observations === readsAt.length && readsAt.length <= 80
  if (!ok) process.exitCode = 1
  return { ok, outcome: r.outcome, reason: r.reason, reads: readsAt.length, checks, readBytes, waitMs }
}

function summarize(rows) {
  const times = rows.map(r => r.waitMs).sort((a, b) => a - b)
  const rank = p => times[Math.ceil(times.length * p) - 1]
  const mean = key => rows.reduce((sum, r) => sum + r[key], 0) / rows.length
  const reasons = {}
  for (const row of rows) reasons[row.reason] = (reasons[row.reason] ?? 0) + 1
  return { n: rows.length, verified: rows.filter(r => r.ok && r.outcome === 'verified').length,
    failures: rows.filter(r => !r.ok), reasons, waitP50: rank(.5), waitP95: rank(.95),
    meanReads: mean('reads'), meanChecks: mean('checks'), meanReadBytes: mean('readBytes') }
}

const results = []
for (const [fieldMs, receiptMs, timeoutMs = 15000] of cases) {
  const rounds = Math.max(fieldMs, receiptMs) === 3000 ? 2 : 6
  const lanes = { base, current }
  const rows = { base: [], current: [] }
  for (const create of Object.values(lanes)) {
    for (let i = 0; i < 20; i++) assert.ok((await sample(create, {})).ok, 'warm-up failed')
  }
  for (let i = 0; i < rounds; i++) {
    for (const lane of i % 2 ? ['current', 'base'] : ['base', 'current']) {
      rows[lane].push(await sample(lanes[lane], { fieldMs, receiptMs, timeoutMs }))
    }
  }
  const pairs = rows.base.flatMap((a, i) => {
    const b = rows.current[i]
    return a.ok && b.ok && a.outcome === 'verified' && b.outcome === 'verified' ? [a.waitMs - b.waitMs] : []
  }).sort((a, b) => a - b)
  results.push({ fieldMs, receiptMs: receiptMs === Infinity ? 'missing' : receiptMs, timeoutMs,
    base: summarize(rows.base), current: summarize(rows.current), verifiedPairs: pairs.length,
    pairedSavingMsP50: pairs[Math.ceil(pairs.length / 2) - 1] ?? null })
}
console.log(JSON.stringify({ scope: 'synthetic F; zero-cost I/O, virtual ms including stops; UTF-8 JSON getState responses only',
  node: process.version, warmupPerLanePerCase: 20, results }, null, 2))
