import assert from 'node:assert/strict'

// All times are offsets from tools.execute on one process clock; no child clock is read.
// The named spans overlap (e.g. exitWait is part of terminate). Never sum them.
export function split({ marks, wallMs }, { cancelledPtc = false } = {}) {
  assert.deepEqual(marks[0], { kind: 'outer.start', at: 0 })
  assert.deepEqual(marks.at(-1), { kind: 'outer.end', at: wallMs })
  const known = []
  const anchors = new Map()
  let childFinish, internalLedger = null
  let first, last, receiving = false
  for (const [i, { kind, at }] of marks.entries()) {
    assert.ok(Number.isFinite(at) && at >= (marks[i - 1]?.at ?? 0), 'unordered clock')
    // Dedicated dispatch evaluates one retained child program per action. Its results precede
    // the form result, unlike the outer PTC program, and must not close the outer span.
    // On PTC cancellation the enclosing program may settle while the form still cleans up.
    if (!cancelledPtc && anchors.has('form.start') && !anchors.has('form.result')) {
      if (kind === 'program.finish') {
        assert.equal(childFinish, undefined, 'overlapping child programs')
        childFinish = at
        continue
      }
      if (kind === 'program.result') {
        assert.ok(Number.isFinite(childFinish), 'child result without finish')
        internalLedger = (internalLedger ?? 0) + (at - childFinish)
        known.push([childFinish, at])
        childFinish = undefined
        continue
      }
    }
    if (kind === 'form.result') assert.equal(childFinish, undefined, 'unfinished child')
    if (kind === 'receiver.start') {
      assert.ok(!receiving)
      receiving = true
      first ??= at
      last = at
    } else if (kind === 'receiver.end') {
      assert.ok(receiving)
      receiving = false
      known.push([last, at])
    } else assert.ok(!anchors.has(kind), `duplicate ${kind}`)
    anchors.set(kind, at)
  }
  assert.ok(!receiving)
  assert.equal(childFinish, undefined, 'unfinished child')
  const earlyFinish = cancelledPtc && anchors.get('program.finish') < anchors.get('form.result')
  if (earlyFinish) assert.ok(anchors.has('program.result'), 'unfinished outer cancellation')
  function span(a, b, measured = false) {
    const start = anchors.get(a), end = anchors.get(b)
    if (start == null || end == null) return null
    assert.ok(end >= start, `${b} before ${a}`)
    if (measured) known.push([start, end])
    return end - start
  }
  const ms = {
    outer: wallMs,
    internalLedger,
    startup: span('program.start', 'program.ready', true),
    spawn: span('program.spawn', 'program.child'),
    childReady: span('program.child', 'program.ready'),
    beforeForm: span('outer.start', 'form.start'),
    beforeFirst: first ?? null,
    betweenArrivals: first == null ? null : last - first,
    lastArrivalToOuter: span('receiver.start', 'outer.end'),
    lastReceiver: span('receiver.start', 'receiver.end'),
    afterReceiver: span('receiver.end', 'cleanup.start'),
    cleanup: span('cleanup.start', 'cleanup.end', true),
    result: span('cleanup.end', 'result.ready', true),
    toFormResult: span('result.ready', 'form.result'),
    toProgramFinish: earlyFinish ? null : span('form.result', 'program.finish'),
    terminate: span('terminate.start', 'terminate.end', true),
    requestExit: span('terminate.request', 'terminate.wait'),
    exitWait: span('terminate.wait', 'terminate.drain'),
    drain: span('terminate.drain', 'terminate.end'),
    ledger: span(anchors.has('terminate.end') ? 'terminate.end' : 'program.finish', 'program.result', true),
    afterLedger: span('program.result', 'outer.end'),
  }
  let covered = 0, cursor = 0
  for (const [start, end] of known.sort(([a], [b]) => a - b)) {
    covered += Math.max(0, end - Math.max(cursor, start))
    cursor = Math.max(cursor, end)
  }
  return { ...ms, unknown: Math.max(0, wallMs - covered) }
}

function distribution(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b)
  const n = sorted.length
  return n ? { n, p50: sorted[Math.ceil(n / 2) - 1], p95: sorted[Math.ceil(n * 0.95) - 1], max: sorted.at(-1) } : null
}

function compare(a, b, value) {
  const right = new Map(b.map(r => [r.round, value(r)]))
  const pairs = a.map(r => [value(r), right.get(r.round)]).filter(pair => pair.every(Number.isFinite))
  const leftMs = distribution(pairs.map(pair => pair[0]))
  const rightMs = distribution(pairs.map(pair => pair[1]))
  return { pairs: pairs.length, leftMs, rightMs,
    p50SavedMs: pairs.length ? leftMs.p50 - rightMs.p50 : null,
    p95SavedMs: pairs.length ? leftMs.p95 - rightMs.p95 : null }
}

export function summarize(jobs, comparison) {
  const [left, right] = comparison ?? []
  const groups = [], workers = [], paired = [], pairedWorkers = []
  const validJob = job => !job.error && job.rows.every(row => row.ok)
  for (const [group, subset] of Map.groupBy(jobs, job => job.group)) {
    const byArm = Map.groupBy(subset, job => job.arm)
    for (const [arm, batch] of byArm) {
      workers.push({ arm, group, attempts: batch.length, completed: batch.filter(validJob).length,
        workerMs: distribution(batch.map(j => j.workerMs)), releaseMs: distribution(batch.map(j => j.release?.wallMs)),
        withReleaseMs: distribution(batch.map(j => j.withReleaseMs)) })
    }
    if (comparison) {
      pairedWorkers.push({ group, ...compare(byArm.get(left).filter(validJob), byArm.get(right).filter(validJob), j => j.withReleaseMs) })
    }
    const rows = subset.flatMap(j => j.rows.map(r => ({ ...r, arm: j.arm, round: j.round, ok: r.ok && !j.error })))
    for (const [phase, phaseRows] of Map.groupBy(rows, r => r.phase)) {
      for (const [arm, armRows] of Map.groupBy(phaseRows, r => r.arm)) {
        const keys = new Set(armRows.flatMap(row => Object.keys(row.ms ?? {})))
        const ms = Object.fromEntries([...keys].map(k => [k, distribution(armRows.map(row => row.ms?.[k]))]))
        groups.push({ arm, group, phase, attempts: armRows.length, completed: armRows.filter(row => row.ok).length, ms })
      }
      if (comparison) {
        const valid = arm => phaseRows.filter(r => r.arm === arm && r.ok)
        paired.push({ group, phase, ...compare(valid(left), valid(right), r => r.ms.outer) })
      }
    }
  }
  return { groups, workers, paired, pairedWorkers }
}
