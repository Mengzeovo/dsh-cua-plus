import test from 'node:test'
import assert from 'node:assert/strict'
import { split } from './stats.mjs'

test('a cancelled outer PTC can finish before its form cleanup; count overlapping work once', () => {
  const marks = ['outer.start', 'form.start', 'receiver.start', 'receiver.end', 'program.finish', 'cleanup.start',
    'cleanup.end', 'result.ready', 'form.result', 'program.result', 'outer.end'].map((kind, at) => ({ kind, at }))
  const clock = { marks, wallMs: 10 }
  assert.throws(() => split(clock), /unfinished child/)
  const ms = split(clock, { cancelledPtc: true })
  assert.equal(ms.internalLedger, null)
  assert.equal(ms.toProgramFinish, null)
  assert.equal(ms.cleanup, 1)
  assert.equal(ms.ledger, 5)
  assert.equal(ms.unknown, 4) // receiver [2,3] plus ledger [4,9], which contains cleanup and result
  assert.throws(() => split({ ...clock, marks: marks.filter(m => m.kind !== 'program.result') }, { cancelledPtc: true }))
})

test('receiver arrival is not completion; cleanup, process wait and unknown gaps remain separate', () => {
  const marks = ['outer.start', 'form.start', 'receiver.start', 'receiver.end', 'receiver.start', 'receiver.end',
    'cleanup.start', 'cleanup.end', 'result.ready', 'form.result', 'program.finish', 'terminate.start',
    'terminate.wait', 'terminate.drain', 'terminate.end', 'program.result', 'outer.end']
    .map((kind, i) => ({ kind, at: [0, 2, 4, 5, 10, 12, 14, 17, 20, 21, 33, 34, 35, 1035, 1036, 1037, 1039][i] }))
  const clock = { marks, wallMs: 1039 }
  const ms = split(clock)
  assert.equal(ms.lastArrivalToOuter, 1029)
  assert.equal(ms.lastReceiver, 2)
  assert.equal(ms.cleanup, 3)
  assert.equal(ms.exitWait, 1000)
  assert.equal(ms.terminate, 1002)
  assert.equal(ms.spawn, null)
  assert.equal(ms.unknown, 27) // 1039 minus receivers 3, cleanup 3, result 3, teardown 1002, ledger 1
  assert.throws(() => split({ ...clock, marks: marks.toReversed() }))
  assert.throws(() => split({ ...clock, wallMs: 1000 }))
  assert.throws(() => split({ ...clock, marks: marks.filter(m => m.kind !== 'receiver.end') }))
})

test('paired comparisons keep failures and charge release once per process', async () => {
  const { summarize } = await import('./stats.mjs')
  const jobs = ['ptc', 'retained'].flatMap((arm, j) => [1, 2].map(round => ({
    arm, round, group: 'clear', workerMs: 400, release: { wallMs: j ? 100 : 0 }, withReleaseMs: j ? 120 : 300,
    rows: [{ phase: 'warm', ok: !j || round === 2, ms: { outer: j ? 10 : 100, cleanup: null } }],
  })))
  const { groups, paired, workers } = summarize(jobs, ['ptc', 'retained'])
  assert.equal(summarize(jobs, ['retained', 'ptc']).paired[0].p50SavedMs, -90)
  assert.equal(summarize(jobs).paired.length, 0)
  const b = groups.find(g => g.arm === 'retained')
  assert.equal(b.attempts, 2)
  assert.equal(b.completed, 1)
  assert.equal(b.ms.cleanup, null)
  assert.equal(paired[0].pairs, 1)
  assert.equal(paired[0].p50SavedMs, 90)
  assert.equal(workers[1].releaseMs.p50, 100)
  assert.equal(workers[1].withReleaseMs.p50, 120)
})
