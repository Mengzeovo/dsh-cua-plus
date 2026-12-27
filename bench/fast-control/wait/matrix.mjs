// Run in its own process: node bench/fast-control/wait/matrix.mjs
// One public F run per point/lane. Only the clock changes, never the runner, receiver or limits.
import assert from 'node:assert/strict'
import { mock } from 'node:test'
import { createFormRunner } from '../../../fast-control/forms/task.mjs'
import { trial } from './trial.mjs'

// Each list gives successive timer durations; repeat the last until ready or stopped.
const lanes = { current: null, fixed100: [100], first25: [25, 75, 100], shifted: [50, 100],
  extra25: [25, 25, 50, 100], backoff: [50, 50, 150] }
const names = Object.keys(lanes)
let serial = 0
async function run(config, intervals) {
  const id = String(++serial).padStart(5, '0')
  const t = await trial(createFormRunner, { ...config, intervals }, id)
  mock.reset() // release the mock call logs between trials in this isolated CLI
  const r = t.result
  assert.deepEqual(t.writes, ['setValue', 'invoke'])
  assert.equal(t.received, 'case-' + id)
  assert.ok(r.guardDisarmed && r.modelCalls === 0 && r.writes === 2)
  assert.equal(r.observations, t.readsAt.length)
  assert.ok(r.observations <= 80)
  if (r.outcome === 'verified') {
    assert.ok(r.reason === 'OK' && r.verifiedSteps === 2)
    assert.ok(t.waitMs >= (config.fieldMs ?? 0) + (config.receiptMs ?? 0))
  } else {
    assert.ok(r.outcome === 'unknown' && r.verifiedSteps === 1)
    assert.ok(r.reason === 'TIMEOUT' || r.reason === 'OBSERVATION_LIMIT')
  }
  return { reason: r.reason, ms: t.waitMs, reads: r.observations, checks: t.checks, readBytes: t.readBytes }
}

let index = 0
async function sweep(config) {
  const rows = {}
  for (const name of index++ % 2 ? names.toReversed() : names) rows[name] = await run(config, lanes[name])
  return rows
}

function summarize(points, lane) {
  const rows = points.map(p => p[lane])
  const paired = points.filter(p => p.current.reason === 'OK' && p[lane].reason === 'OK')
  const delta = paired.map(p => p[lane].ms - p.current.ms).sort((a, b) => a - b)
  const rank = p => delta[Math.ceil(delta.length * p) - 1] ?? null
  const sum = key => rows.reduce((a, r) => a + r[key], 0)
  const changed = key => points.filter(p => p[lane][key] > p.current[key]).length
  return { n: rows.length, verified: rows.filter(r => r.reason === 'OK').length, paired: paired.length,
    faster: delta.filter(d => d < 0).length, slower: delta.filter(d => d > 0).length,
    slowerMaxMs: delta.at(-1), deltaMsP50: rank(.5), deltaMsP95: rank(.95),
    moreReads: changed('reads'), moreChecks: changed('checks'), moreReadBytes: changed('readBytes'),
    totalMs: sum('ms'), reads: sum('reads'), checks: sum('checks'), readBytes: sum('readBytes') }
}

for (let i = 0; i < 20; i++) await sweep({})
const points = []
for (let ms = 0; ms <= 3000; ms++) {
  points.push(await sweep({ fieldMs: ms }), await sweep({ receiptMs: ms }))
}
const results = Object.fromEntries(names.map(lane => [lane, summarize(points, lane)]))
const edges = []
for (const [receiptMs, timeoutMs] of [[10, 2000], [50, 2000], [250, 2000], [3000, 15000],
  [1900, 2000], [7500, 15000], [Infinity, 2000], [Infinity, 15000]]) {
  const rows = await sweep({ receiptMs, timeoutMs })
  edges.push({ receiptMs: receiptMs === Infinity ? 'missing' : receiptMs, timeoutMs, rows })
}
console.log(JSON.stringify({
  scope: 'Synthetic F. Virtual timer intervals, zero I/O cost. Not wall time. UTF-8 JSON getState responses only.',
  matrix: 'Field or receipt 0..3000 ms (other instant); per lane, excludes 20 warmups and separate edges.',
  delta: 'candidate minus current on verified pairs; totals include stops; independent receipts checked',
  node: process.version, lanes, results, edges,
}, null, 2))
