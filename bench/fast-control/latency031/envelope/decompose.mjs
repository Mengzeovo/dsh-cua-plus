import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// Non-overlapping hierarchical interval decomposition. Pure functions; no timing side effects.

export function partitionSpan({ name, group, start, end, children = [], gapLabel, gapGroup }) {
  assert.ok(Number.isFinite(start) && Number.isFinite(end) && end >= start, `Invalid span ${name}: ${start}..${end}`)
  const leaves = []
  let cursor = start
  const sorted = [...children].sort((a, b) => a.start - b.start)
  for (const child of sorted) {
    const cs = Math.max(start, Math.min(end, child.start))
    const ce = Math.max(cs, Math.min(end, child.end))
    assert.ok(cs >= cursor - 1e-6, `Overlapping sibling in ${name}: ${child.name} starts ${cs} < cursor ${cursor}`)
    if (cs > cursor) {
      const label = gapLabel || (name + '.other')
      leaves.push({ name: label, group: gapGroup || group, start: cursor, end: cs, ms: cs - cursor, residual: true })
    }
    if (ce > cs) {
      if (child.children?.length) leaves.push(...partitionSpan({ ...child, start: cs, end: ce }))
      else leaves.push({ name: child.name, group: child.group || group, start: cs, end: ce, ms: ce - cs, residual: false })
    }
    cursor = Math.max(cursor, ce)
  }
  if (cursor < end) {
    const label = gapLabel || (name + '.other')
    leaves.push({ name: label, group: gapGroup || group, start: cursor, end, ms: end - cursor, residual: true })
  }
  return leaves
}

function quantileNearestRank(values, q) {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))]
}

const round3 = value => (value == null ? null : Math.round(value * 1000) / 1000)

export function analyzeWorker({ worker, child }) {
  const samples = worker.samples || []
  const callsMs = samples.reduce((s, x) => s + x.wallMs, 0)
  const releaseMs = worker.release?.wallMs ?? null
  const workerMs = worker.workerMs
  const overhead = releaseMs == null ? null : workerMs - callsMs - releaseMs
  const base = {
    index: worker.index ?? null,
    block: worker.block ?? null,
    round: worker.round ?? null,
    mode: worker.mode ?? null,
    copy: worker.copy ?? null,
    status: worker.status,
    sampleCount: samples.length,
    workerMs, callsMs, releaseMs, overhead,
    verified: samples.filter(s => s.result?.outcome === 'verified').length,
    complete: false,
  }
  if (!child || child.exitAt == null || !Number.isFinite(workerMs)) {
    return { ...base, error: child?.importError || worker.error || 'missing child exit marks', leaves: [], groups: {}, legacyOverheadAttribution: null }
  }

  const byKind = new Map()
  for (const m of child.marks || []) {
    if (!byKind.has(m.kind)) byKind.set(m.kind, [])
    byKind.get(m.kind).push(m)
  }
  const one = kind => {
    const list = byKind.get(kind) || []
    assert.ok(list.length <= 1, `Duplicate singleton mark ${kind}: ${list.length}`)
    return list[0]?.at ?? null
  }
  const indexed = kind => {
    const list = byKind.get(kind) || []
    const map = new Map()
    for (const m of list) { assert.ok(!map.has(m.index), `Duplicate ${kind}[${m.index}]`); map.set(m.index, m.at) }
    return map
  }

  const t0 = child.wrapperEntryAt
  const tEnd = child.exitAt
  const stages = []
  const add = (name, group, s, e, children = [], gapLabel) => {
    if (s != null && e != null && e >= s) stages.push({ name, group, start: s, end: e, children, gapLabel })
  }

  add('wrapper.setup', 'process.bootAndImports', t0, one('trials.import.start'))
  add('trials.importAndTla', 'process.bootAndImports', one('trials.import.start'), one('module.body.start'), [
    { name: 'harness.topLevelHostLoads', group: 'process.bootAndImports', start: one('harness.body.start') ?? Infinity, end: one('harness.tla.end') ?? -Infinity }
  ].filter(c => Number.isFinite(c.start) && Number.isFinite(c.end)), 'trials.staticImportsOther')
  add('stdin.readParse', 'process.bootAndImports', one('stdin.read.start'), one('stdin.read.end'))
  add('probes.dynamicImport', 'process.bootAndImports', one('probes.load.start'), one('probes.load.end'))
  add('probes.install', 'process.bootAndImports', one('probes.load.end'), one('probes.install.end'))
  add('host.open', 'host.open', one('openHost.start'), one('openHost.end'))

  const preMap = indexed('case.pre.start')
  const execSMap = indexed('case.exec.start')
  const execEMap = indexed('case.exec.end')
  const endMap = indexed('case.end')
  const caseIndices = [...preMap.keys()].sort((a, b) => a - b)
  const caseChildren = []
  for (const i of caseIndices) {
    const ps = preMap.get(i), es = execSMap.get(i), ee = execEMap.get(i), ce = endMap.get(i)
    if (ps != null && es != null) caseChildren.push({ name: `case[${i}].fixtureAndArgs`, group: 'case.nonWall', start: ps, end: es })
    if (es != null && ee != null) caseChildren.push({ name: `case[${i}].wall`, group: 'case.wall', start: es, end: ee })
    if (ee != null && ce != null) caseChildren.push({ name: `case[${i}].post`, group: 'case.nonWall', start: ee, end: ce })
  }
  const firstCaseStart = caseIndices.length ? preMap.get(caseIndices[0]) : null
  const lastCaseEnd = caseIndices.length ? (endMap.get(caseIndices.at(-1)) ?? execEMap.get(caseIndices.at(-1))) : null
  const runChildren = [
    { name: 'forms.plugin.dynamicImport', group: 'forms.pluginSetup', start: one('plugin.import.start'), end: one('plugin.import.end') },
  ].filter(c => c.start != null && c.end != null && c.end >= c.start)
  if (firstCaseStart != null && lastCaseEnd != null) runChildren.push({ name: 'cases.loop', group: 'case.nonWall', start: firstCaseStart, end: lastCaseEnd, children: caseChildren, gapLabel: 'cases.betweenCases', gapGroup: 'case.nonWall' })
  const fcS = one('fixture.close.start'), fcE = one('fixture.close.end')
  if (fcS != null && fcE != null && fcE >= fcS) runChildren.push({ name: 'fixture.close', group: 'case.nonWall', start: fcS, end: fcE })
  add('run.invoke', 'case.nonWall', one('run.invoke.start') ?? one('run.start'), one('run.invoke.end') ?? fcE, runChildren, 'run.other')

  const closeChildren = [
    { name: 'host.releaseBlock', group: 'host.release', start: one('release.block.start') ?? Infinity, end: one('release.block.end') ?? -Infinity },
    { name: 'scope.dispose', group: 'host.dispose', start: one('scope.dispose.start') ?? Infinity, end: one('scope.dispose.end') ?? -Infinity },
    { name: 'runtime.dispose', group: 'host.dispose', start: one('runtime.dispose.start') ?? Infinity, end: one('runtime.dispose.end') ?? -Infinity },
  ].filter(c => Number.isFinite(c.start) && Number.isFinite(c.end) && c.end >= c.start)
  add('host.close', 'host.dispose', one('host.close.start'), one('host.close.end'), closeChildren, 'close.other')
  add('script.teardown', 'script.tail', one('host.close.end'), one('script.end'))
  add('eventLoop.drain', 'script.tail', one('script.end'), child.beforeExitFirstAt ?? tEnd)
  add('process.exitPhase', 'script.tail', child.beforeExitFirstAt, tEnd)

  const leaves = partitionSpan({
    name: 'child.total', group: 'unattributed', start: t0, end: tEnd,
    children: stages, gapLabel: 'child.unattributedGap', gapGroup: 'unattributed',
  })
  const leafSum = leaves.reduce((s, l) => s + l.ms, 0)
  assert.ok(Math.abs(leafSum - (tEnd - t0)) < 1e-4, `Leaf sum ${leafSum} != child span ${tEnd - t0}`)

  const groups = {}
  for (const leaf of leaves) groups[leaf.group] = (groups[leaf.group] || 0) + leaf.ms

  // Reconcile durations, never subtract timestamps from different processes.
  const p = worker.parentTiming
  const caseWallLeafMs = leaves.filter(l => l.group === 'case.wall').reduce((s, l) => s + l.ms, 0)
  const releaseBlockMs = leaves.filter(l => l.name === 'host.releaseBlock').reduce((s, l) => s + l.ms, 0)
  const caseWallBoundaryDeltaMs = caseWallLeafMs - callsMs
  const releaseBoundaryDeltaMs = releaseBlockMs - (releaseMs ?? 0)
  const childNonWallNonReleaseMs = (tEnd - t0) - caseWallLeafMs - releaseBlockMs

  const childOverheadGroups = {}
  for (const leaf of leaves) {
    if (leaf.group === 'case.wall' || leaf.name === 'host.releaseBlock') continue
    childOverheadGroups[leaf.group] = (childOverheadGroups[leaf.group] || 0) + leaf.ms
  }

  let outsideChildMs = null, exitEventToCloseMs = null
  let legacyOverheadAttribution = null
  if (p && releaseMs != null) {
    // Includes process launch, final trace flush, shutdown and pipe drain.
    outsideChildMs = workerMs - (tEnd - t0)
    if (p.exitAt != null) exitEventToCloseMs = p.closeAt - p.exitAt
    const reconciled = outsideChildMs + childNonWallNonReleaseMs + caseWallBoundaryDeltaMs + releaseBoundaryDeltaMs
    assert.ok(Math.abs(reconciled - overhead) < 1e-3, `Legacy overhead reconciliation mismatch: ${reconciled} vs ${overhead}`)
    legacyOverheadAttribution = {
      ...childOverheadGroups,
      caseWallBoundaryDeltaMs,
      releaseBoundaryDeltaMs,
      outsideChildMs,
      sumMs: reconciled,
    }
  }

  const caseWallCheck = caseIndices.map(i => {
    const es = execSMap.get(i), ee = execEMap.get(i)
    return es != null && ee != null && samples[i] ? Math.abs((ee - es) - samples[i].wallMs) : null
  }).filter(x => x != null)
  const requiredPresent = [one('trials.import.start'), one('module.body.start'), one('stdin.read.start'), one('openHost.start'), one('openHost.end'), one('run.invoke.start'), one('run.invoke.end'), one('host.close.start'), one('host.close.end'), one('script.end')].every(x => x != null)
    && releaseMs != null && samples.length > 0 && caseIndices.length === samples.length && caseWallCheck.length === samples.length && (worker.error == null)

  const topLeaves = [...leaves].filter(l => l.ms > 0.05).sort((a, b) => b.ms - a.ms).slice(0, 6).map(l => ({ name: l.name, ms: round3(l.ms) }))
  const scriptEndDrainMs = (child.beforeExitFirstAt ?? tEnd) - (one('script.end') ?? tEnd)

  return {
    ...base,
    complete: requiredPresent,
    childSpanMs: tEnd - t0,
    groups,
    legacyOverheadAttribution,
    bridge: { outsideChildMs, exitEventToCloseMs, caseWallBoundaryDeltaMs, releaseBoundaryDeltaMs },
    maxCaseWallBoundaryErrorMs: caseWallCheck.length ? Math.max(...caseWallCheck) : null,
    scriptEndDrainMs,
    beforeExitCountDeltaMs: child.beforeExitLastAt != null && child.beforeExitFirstAt != null ? child.beforeExitLastAt - child.beforeExitFirstAt : null,
    scriptEndResources: child.scriptEndResources || [],
    importError: child.importError || null,
    topLeaves,
    leaves: leaves.map(l => ({ name: l.name, group: l.group, ms: round3(l.ms), residual: l.residual })),
  }
}

export function summarizeWorkers(reports) {
  const ok = reports.filter(r => r.complete && Number.isFinite(r.workerMs))
  const stat = vals => ({
    n: vals.length,
    p50: round3(quantileNearestRank(vals, 0.5)),
    p95: round3(quantileNearestRank(vals, 0.95)),
    max: vals.length ? round3(Math.max(...vals)) : null,
    mean: vals.length ? round3(vals.reduce((s, x) => s + x, 0) / vals.length) : null,
  })
  const groupNames = [...new Set(ok.flatMap(r => Object.keys(r.groups || {})))].sort()
  const groupStats = {}
  for (const g of groupNames) groupStats[g] = stat(ok.map(r => r.groups?.[g]).filter(Number.isFinite))
  const byRound = {}
  for (const r of ok) {
    const key = String(r.round)
    if (!byRound[key]) byRound[key] = []
    byRound[key].push(r)
  }
  const roundsSummary = {}
  for (const [k, list] of Object.entries(byRound)) {
    const gAgg = {}
    for (const g of groupNames) gAgg[g] = stat(list.map(r => r.groups?.[g]).filter(Number.isFinite)).mean
    roundsSummary[k] = { count: list.length, workerMs: stat(list.map(r => r.workerMs)), overhead: stat(list.map(r => r.overhead).filter(x => x != null)), meanGroupsMs: gAgg }
  }
  const worst = [...ok].sort((a, b) => (b.overhead ?? 0) - (a.overhead ?? 0)).slice(0, 10).map(r => ({
    index: r.index, block: r.block, round: r.round, mode: r.mode, workerMs: round3(r.workerMs), callsMs: round3(r.callsMs), releaseMs: round3(r.releaseMs), overhead: round3(r.overhead),
    scriptEndDrainMs: round3(r.scriptEndDrainMs), scriptEndResources: r.scriptEndResources, topLeaves: r.topLeaves, bridge: r.bridge && { outsideChildMs: round3(r.bridge.outsideChildMs), exitEventToCloseMs: round3(r.bridge.exitEventToCloseMs) },
  }))
  return {
    workerCount: reports.length,
    completeCount: reports.filter(r => r.complete).length,
    verifiedSamples: reports.reduce((s, r) => s + (r.verified || 0), 0),
    sampleTotal: reports.reduce((s, r) => s + (r.sampleCount || 0), 0),
    workerMs: stat(ok.map(r => r.workerMs)),
    overhead: stat(ok.map(r => r.overhead).filter(x => x != null)),
    groupStats,
    rounds: roundsSummary,
    worstOverhead: worst,
  }
}

export function analyzeRun(dir) {
  const lines = readFileSync(join(dir, 'workers.jsonl'), 'utf8').trim().split('\n').filter(Boolean)
  const reports = []
  for (const line of lines) {
    const worker = JSON.parse(line)
    let child = worker.childEnvelope ?? null
    if (!child && worker.marksFile) {
      try { child = JSON.parse(readFileSync(join(dir, worker.marksFile), 'utf8')) } catch {}
    }
    reports.push(analyzeWorker({ worker, child }))
  }
  return { generatedAt: new Date().toISOString(), summary: summarizeWorkers(reports), workers: reports }
}

if (import.meta.main) {
  const [dir, flag, out] = process.argv.slice(2)
  assert.ok(dir && (flag == null || flag === '--out'), 'Usage: node decompose.mjs RUN_DIR [--out NEW_JSON]')
  const result = analyzeRun(dir)
  const text = JSON.stringify(result, null, 2)
  if (flag === '--out') { assert.ok(out); writeFileSync(out, text + '\n', { flag: 'wx' }) }
  else process.stdout.write(text + '\n')
}
