import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { quantile, replayMeter } from './replay.mjs'

export const quantileMethod = 'linear-type7'
export const pairQuantilesMethod = 'linear-type7'

const DURATION_METRICS = [
  'userToIndependentReceiptMs',
  'userToFinalAnswerMs',
  'userToNotificationMs',
  'driverToIndependentReceiptMs',
  'driverToFinalAnswerMs',
  'modelBusyUnionMs',
  'toolUnionMs',
  'httpRoundTripUnionMs',
  'cleanupMs',
]

function toSummary(item) {
  if (item && Array.isArray(item.events)) return replayMeter(item)
  if (item && item.snapshot && Array.isArray(item.snapshot.events)) return replayMeter(item.snapshot)
  throw new Error('invalid-run: expected meter snapshot (with events) or {snapshot}')
}

function pairKeyOf(s) {
  return typeof s.meta?.pairKey === 'string' && s.meta.pairKey ? s.meta.pairKey : s.taskId
}

function distStats(values) {
  const finite = values.filter((v) => typeof v === 'number' && Number.isFinite(v))
  return {
    count: finite.length,
    missing: values.length - finite.length,
    p50: finite.length ? quantile(finite, 0.5) : null,
    p95: finite.length ? quantile(finite, 0.95) : null,
  }
}

function countStat(values) {
  const known = values.filter((v) => typeof v === 'number' && Number.isFinite(v))
  const complete = known.length === values.length
  return {
    sum: complete ? known.reduce((a, b) => a + b, 0) : null,
    observedSum: known.reduce((a, b) => a + b, 0),
    mean: complete && known.length ? known.reduce((a, b) => a + b, 0) / known.length : null,
    p50: complete && known.length ? quantile(known, 0.5) : null,
    p95: complete && known.length ? quantile(known, 0.95) : null,
    knownRuns: known.length,
    unknownRuns: values.length - known.length,
    complete,
  }
}

function summarizeList(summaries, options = {}) {
  const expectedVersion = options.expectedVersion
  const seenPairs = new Map()
  for (const s of summaries) {
    if (expectedVersion !== undefined && s.version !== expectedVersion) throw new Error('version-mismatch: ' + s.version + ' != ' + expectedVersion)
    if (options.batchId !== undefined && s.batchId !== options.batchId) throw new Error('batch-mismatch: ' + s.batchId + ' != ' + options.batchId)
    if (options.executionClass !== undefined && s.executionClass !== options.executionClass) throw new Error('executionClass-mismatch: ' + s.executionClass + ' != ' + options.executionClass)
    const pk = pairKeyOf(s)
    if (seenPairs.has(pk)) throw new Error('duplicate-pair-key: ' + pk)
    seenPairs.set(pk, s)
  }
  const outcomes = { verified: 0, failed: 0, timeout: 0, cancelled: 0, denied: 0, unknown: 0 }
  for (const s of summaries) outcomes[s.outcome] = (outcomes[s.outcome] || 0) + 1
  const correctSummaries = summaries.filter((s) => s.verified === true)
  const metrics = {}
  for (const k of DURATION_METRICS) {
    metrics[k] = distStats(correctSummaries.map((s) => s[k]))
  }
  const out = {
    total: summaries.length,
    denominatorBasis: 'all-runs-including-failures-timeouts-cancels-and-unknown',
    verifiedCount: correctSummaries.length,
    correctRate: summaries.length ? correctSummaries.length / summaries.length : null,
    outcomes,
    validationFailedRuns: summaries.filter((s) => !s.validation.ok).length,
    missingUserInitiated: summaries.filter((s) => s.userInitiatedAt === null).length,
    missingIndependentReceipt: correctSummaries.filter((s) => s.independentReceiptAt === null).length,
    missingFinalAnswer: correctSummaries.filter((s) => s.finalAnswerAt === null).length,
    zeroModelCleanRuns: summaries.filter((s) => s.zeroModelBasis === 'caller-declared-boundary' && !s.boundaryViolated).length,
    boundaryViolatedRuns: summaries.filter((s) => s.boundaryViolated).length,
    mainActualSends: countStat(summaries.map((s) => s.mainActualSends)),
    mainCompleteResponses: countStat(summaries.map((s) => s.mainCompleteResponses)),
    auxActualSends: countStat(summaries.map((s) => s.auxActualSends)),
    auxCompleteResponses: countStat(summaries.map((s) => s.auxCompleteResponses)),
    mainLogicalRequests: countStat(summaries.map((s) => s.mainLogicalRequests)),
    auxLogicalRequests: countStat(summaries.map((s) => s.auxLogicalRequests)),
    retriesScheduledSum: summaries.reduce((a, s) => a + (s.retriesScheduled || 0), 0),
    retriesStartedSum: summaries.reduce((a, s) => a + (s.retriesStarted || 0), 0),
    mainPhysicalCoverageCounts: summaries.reduce((acc, s) => { const k = s.model.physicalCoverage; acc[k] = (acc[k] || 0) + 1; return acc }, {}),
    metrics,
  }
  for (const k of DURATION_METRICS) out[k] = out.metrics[k]
  return out
}

export function summarizeArm(runs, options = {}) {
  if (!Array.isArray(runs)) throw new Error('runs must be an array')
  return summarizeList(runs.map(toSummary), options)
}

function validateComparable(S, P, options) {
  if (!S.length || !P.length) throw new Error('empty-arm: both S and P must be non-empty')
  const execClasses = new Set([...S, ...P].map((s) => s.executionClass))
  if (execClasses.size !== 1) throw new Error('executionClass-mismatch: cross executionClass comparison refused')
  const batches = new Set([...S, ...P].map((s) => s.batchId))
  if (batches.size !== 1) throw new Error('batch-mismatch: cross batch comparison refused')
  if (new Set([...S, ...P].map(s => s.version)).size !== 1) throw new Error('version-mismatch: compare the same revision')
  for (const [side, runs] of [['S', S], ['P', P]]) {
    if (runs.some(s => s.meta.side !== side)) throw new Error('side-mismatch: ' + side)
  }
  const pMap = new Map(P.map((s) => [pairKeyOf(s), s]))
  for (const s of S) {
    const pk = pairKeyOf(s)
    const p = pMap.get(pk)
    if (p && (s.meta.taskKind === 'card031' || p.meta.taskKind === 'card031')) {
      if (p.taskId === s.taskId || !['clear', 'delayed'].includes(pk) ||
          ![s, p].every(r => r.meta.taskKind === 'card031' && r.meta.scenario === pk)) {
        throw new Error('task-mismatch on isolated card ' + pk)
      }
    } else if (p && p.taskId !== s.taskId) throw new Error('task-mismatch on pairKey ' + pk + ': ' + s.taskId + ' vs ' + p.taskId)
  }
  if (options.expectedVersion !== undefined) {
    for (const s of [...S, ...P]) if (s.version !== options.expectedVersion) throw new Error('version-mismatch: ' + s.version)
  }
}

function pairedMetric(Smap, Pmap, commonCorrectKeys, key) {
  const sVals = [], pVals = [], deltas = []
  let skippedMissing = 0
  for (const k of commonCorrectKeys) {
    const sv = Smap.get(k)[key], pv = Pmap.get(k)[key]
    if (typeof sv === 'number' && Number.isFinite(sv) && typeof pv === 'number' && Number.isFinite(pv)) {
      sVals.push(sv); pVals.push(pv); deltas.push(pv - sv)
    } else skippedMissing++
  }
  const ds = deltas.slice().sort((a, b) => a - b)
  return {
    count: sVals.length,
    skippedMissing,
    S: distStats(sVals),
    P: distStats(pVals),
    pairDeltaPminusS: ds.length ? { p50: quantile(ds, 0.5), p95: quantile(ds, 0.95), min: ds[0], max: ds[ds.length - 1] } : null,
  }
}

export function compareArms(runsS, runsP, options = {}) {
  if (!Array.isArray(runsS) || !Array.isArray(runsP)) throw new Error('runsS and runsP must be arrays')
  const S = runsS.map(toSummary), P = runsP.map(toSummary)
  const Ssum = summarizeList(S, options), Psum = summarizeList(P, options)
  validateComparable(S, P, options)
  const Smap = new Map(S.map((s) => [pairKeyOf(s), s]))
  const Pmap = new Map(P.map((s) => [pairKeyOf(s), s]))
  const allKeys = Array.from(new Set([...Smap.keys(), ...Pmap.keys()])).sort()
  const commonKeys = allKeys.filter((k) => Smap.has(k) && Pmap.has(k))
  const commonCorrectKeys = commonKeys.filter((k) => Smap.get(k).verified === true && Pmap.get(k).verified === true)
  const metrics = {}
  for (const key of DURATION_METRICS) metrics[key] = pairedMetric(Smap, Pmap, commonCorrectKeys, key)
  const uname = (a, b) => (a !== null && b !== null ? b - a : null)
  const table = [
    { metric: 'verifiedRate', S: Ssum.verifiedCount + '/' + Ssum.total, P: Psum.verifiedCount + '/' + Psum.total, change: null, evidence: 'total denominator includes failures/timeouts/cancels/unknown' },
    ...['userToIndependentReceiptMs', 'userToFinalAnswerMs'].map((key) => {
      const m = metrics[key]
      const evidence = m.count > 0
        ? 'paired common verified runs n=' + m.count + ' (of common correct ' + commonCorrectKeys.length + ', skippedMissing=' + m.skippedMissing + '); quantile=' + quantileMethod + '; independent receipt uses independent-oracle/target-observed only'
        : 'unknown/unmeasured: no complete pair with non-null duration and user-initiated origin'
      return { metric: key, S: m.count ? m.S.p50 : null, P: m.count ? m.P.p50 : null, change: m.count ? uname(m.S.p50, m.P.p50) : null, evidence, p95: m.count ? { S: m.S.p95, P: m.P.p95 } : null }
    }),
    {
      metric: 'mainActualSendsAndCompleteResponses',
      S: { sends: Ssum.mainActualSends.sum, completeResponses: Ssum.mainCompleteResponses.sum },
      P: { sends: Psum.mainActualSends.sum, completeResponses: Psum.mainCompleteResponses.sum },
      change: {
        sends: uname(Ssum.mainActualSends.sum, Psum.mainActualSends.sum),
        completeResponses: uname(Ssum.mainCompleteResponses.sum, Psum.mainCompleteResponses.sum),
      },
      evidence: 'physical sends require correlated trusted physical-send hook; complete responses require correlated transport EOF evidence; null=unknown (never 0)',
    },
  ]
  return {
    executionClass: S[0].executionClass,
    batchId: S[0].batchId,
    version: options.expectedVersion ?? S[0].version,
    quantileMethod,
    pairDeltaQuantileMethod: 'linear-type7 on per-pair (P - S) for common correct pairs only',
    S: Ssum,
    P: Psum,
    pairing: {
      totalPairKeys: allKeys.length,
      commonKeys: commonKeys.length,
      commonCorrectKeys: commonCorrectKeys.length,
      commonCorrectPairKeys: commonCorrectKeys,
      excludedByOutcome: commonKeys.length - commonCorrectKeys.length,
      unmatchedS: allKeys.filter((k) => Smap.has(k) && !Pmap.has(k)),
      unmatchedP: allKeys.filter((k) => Pmap.has(k) && !Smap.has(k)),
    },
    metrics,
    table,
  }
}

const isCli = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
if (isCli) {
  const args = process.argv.slice(2)
  if (!args.length) {
    process.stderr.write('usage: node aggregate.mjs <manifest.json | --out result.json manifest.json>\n')
    process.exit(2)
  }
  let outPath = null
  if (args[0] === '--out') { outPath = args[1]; args.splice(0, 2) }
  const manifestPath = path.resolve(args[0])
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  const baseDir = path.dirname(manifestPath)
  const loadAll = (list) => list.map((p) => JSON.parse(fs.readFileSync(path.resolve(baseDir, p), 'utf8')))
  const result = compareArms(loadAll(manifest.runsS), loadAll(manifest.runsP), {
    expectedVersion: manifest.expectedVersion,
  })
  const text = JSON.stringify(result, null, 2)
  if (outPath) fs.writeFileSync(path.resolve(outPath), text + '\n')
  process.stdout.write(text + '\n')
}
