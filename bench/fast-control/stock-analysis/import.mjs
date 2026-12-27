import { readFileSync } from 'node:fs'
import { isDeepStrictEqual as same } from 'node:util'
import { baseline as frozenBase, comparisonV1, groups, schedule, summarize } from '../perf031/protocol.mjs'

const reject = reason => ({ accepted: false, reason, summary: null })
const digest = s => typeof s === 'string' && /^sha256:[a-f0-9]{64}$/.test(s)

// runBatch returns the protocol itself; the CLI adds all three environment fields together.
function synthetic(report, expected) {
  const { schema, provenance, baseline, candidate, runId, mode, compactContext, harness, environment, comparison } = report
  if (schema !== 'perf031/v1' || provenance !== 'synthetic' || baseline !== frozenBase || !digest(expected) ||
      candidate !== expected || typeof runId !== 'string' || !/^[a-f0-9]{8}$/.test(runId) ||
      !['ptc', 'dedicated'].includes(mode) || typeof compactContext !== 'boolean') return false
  if (harness === undefined && environment === undefined && comparison === undefined) return true
  return digest(harness) && environment?.host === '0.3.0-rc.4' && environment.receiver === 'synthetic' &&
    environment.transport === 'in-memory' && same(comparison, comparisonV1)
}

const counts = ['mainRequests', 'auxRequests', 'modelSessions', 'outerCalls', 'internalCalls', 'attemptedCalls',
  'observations', 'writes', 'inputBytes', 'outputBytes', 'stateBytes', 'modelInputBytes', 'modelOutputBytes', 'payloadBytes']
const duration = n => n === null || (Number.isFinite(n) && n >= 0)

function validRow(row, branches) {
  if (!row || typeof row.receiptOk !== 'boolean' || !duration(row.wallMs) || !duration(row.syntheticJudgmentMs) ||
      ![row.waitMs, row.planningRequests, row.finalRequests, row.realModelMs].every(v => v === null) ||
      !counts.every(k => row[k] === null || (Number.isSafeInteger(row[k]) && row[k] >= 0))) return false
  if (row.ok === false) return typeof row.reason === 'string' && row.reason.length > 0
  // Earlier v1 files have counters only. Where a trace is present it must support the verdict.
  if (row.trace !== undefined) {
    if (!Array.isArray(row.trace) || row.trace.length !== row.internalCalls ||
        !same(row.trace.filter(m => m !== 'getState'), ['setValue', 'setValue', 'setValue', 'invoke']) ||
        row.trace.slice(0, 2).some(m => m !== 'getState') ||
        row.trace.some((m, i, trace) => m !== 'getState' && trace[i + 1] !== 'getState')) return false
  }
  return row.ok === true && row.reason === null && row.receiptOk && row.outcome === 'verified' &&
    row.verifiedSteps === 4 && row.wallMs !== null && row.mainRequests === 0 && row.auxRequests === branches &&
    row.modelSessions === Number(branches > 0) && row.outerCalls === 1 && row.writes === 4 &&
    row.observations >= 6 + branches && row.internalCalls === row.observations + row.writes &&
    row.attemptedCalls === row.internalCalls && row.bridge?.arm === 1 && row.bridge.disarm === 1 && row.bridge.cancel === 0
}

function validPairs({ pairs, runId }) {
  const expected = schedule(runId)
  if (!Array.isArray(pairs) || pairs.length !== expected.length) return false
  return expected.every((slot, i) => {
    if (!pairs[i]) return false
    const { base, candidate, ...identity } = pairs[i]
    const branches = groups.indexOf(slot.group)
    return same(identity, slot) && validRow(base, branches) && validRow(candidate, branches)
  })
}

export function importPerformance(report, expectedCandidate) {
  if (report?.batchError !== null) return reject('batch-failed')
  if (!synthetic(report, expectedCandidate)) return reject('wrong-comparison')
  if (!validPairs(report)) return reject('invalid-pair')
  const { runId, mode, candidate, baseline, compactContext, pairs } = report
  const summary = Object.fromEntries(groups.map(group => [group,
    summarize(pairs.filter(p => p.group === group && p.phase === 'measured'))]))
  if (!same(summary, report.summary)) return reject('summary-mismatch')
  return { accepted: true, scope: 'synthetic/F+', runId, mode, candidate, baseline, compactContext, summary,
    harness: report.harness ?? null,
    live: { S: null, P: null, K: null }, fullTaskSpeedup: null }
}

// Only import saved JSON. A successful analysis can still return accepted:false.
if (import.meta.main) {
  const [expected, path, ...extra] = process.argv.slice(2)
  let report
  try {
    if (path && !extra.length) report = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''))
  } catch {
    // Return a fixed error without forwarding labels, paths or malformed input.
  }
  console.log(JSON.stringify(report ? importPerformance(report, expected) : reject('invalid-input')))
}
