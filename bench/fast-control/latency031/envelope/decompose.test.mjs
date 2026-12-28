import assert from 'node:assert/strict'
import test from 'node:test'
import { partitionSpan, analyzeWorker, summarizeWorkers } from './decompose.mjs'

function makeFixture({ injectDisposeMs = 0, injectDrainMs = 0, omitScriptEnd = false } = {}) {
  const timeOrigin = 1_700_000_000_000
  let at = 10_000
  const marks = []
  const push = (kind, extra) => { marks.push({ kind, at, ...extra }); return at }
  at += 5 // wrapperEntryAt at 10000
  const wrapperEntryAt = 10000
  push('trials.import.start'); at += 20
  push('harness.body.start'); at += 30
  push('harness.tla.end'); at += 5
  push('module.body.start'); at += 2
  push('stdin.read.start'); at += 3
  push('stdin.read.end'); at += 1
  push('probes.load.start'); at += 8
  push('probes.load.end'); at += 4
  push('probes.install.end'); at += 2
  push('openHost.start'); at += 120
  push('openHost.end'); at += 1
  push('run.invoke.start'); at += 0.5
  push('run.start'); at += 2
  push('plugin.import.start'); at += 25
  push('plugin.import.end'); at += 40
  push('clock.loaded.end'); at += 1
  const samples = []
  for (let i = 0; i < 2; i++) {
    push('cases.setup.end', { index: 0 })
    push('case.pre.start', { index: i }); at += 6
    push('case.exec.start', { index: i }); at += 50; push('case.exec.end', { index: i })
    at += 3
    push('case.end', { index: i })
    samples.push({ wallMs: 50 - 0.02, result: { outcome: 'verified' } })
    at += 2
  }
  push('fixture.close.start'); at += 5; push('fixture.close.end'); at += 1
  push('run.invoke.end'); at += 1
  push('host.close.start'); at += 1
  push('release.block.start'); at += 30; push('release.block.end'); at += 1
  push('scope.dispose.start'); at += 20 + injectDisposeMs; push('scope.dispose.end'); at += 1
  push('runtime.dispose.start'); at += 15; push('runtime.dispose.end'); at += 1
  push('host.close.end', { releaseWallMs: 30 }); at += 2
  if (!omitScriptEnd) push('script.end')
  const scriptEndAt = at
  at += 10 + injectDrainMs
  const beforeExitFirstAt = at
  at += 1
  const exitAt = at
  push('run.afterDummy') // extra mark ignored by decomposer, but keep monotonic after exit? avoid: remove
  marks.pop()
  const child = { wrapperEntryAt, timeOrigin, marks, scriptEndResources: ['PipeWrap', 'MessagePort'], beforeExitFirstAt, beforeExitLastAt: beforeExitFirstAt, exitAt, importError: null }
  const spawnCallAt = 1000, closeAt = (timeOrigin + exitAt) - (timeOrigin + 1000) // computed below exactly
  void spawnCallAt; void closeAt
  // Choose parent closeAt so workerMs is exact on epoch timeline:
  const parentTimeOrigin = timeOrigin
  const childExitEpoch = timeOrigin + exitAt
  const postExitMs = 7
  const closeAtRel = childExitEpoch - timeOrigin + postExitMs // child exitAt relative to parent monotonic clock when origins equal
  void closeAtRel
  const closeAtPerf = exitAt + postExitMs // since same timeOrigin, child perfAt and parent perfAt share origin
  const preEntryMs = (timeOrigin + wrapperEntryAt) - (timeOrigin + 900) // wrapperEntryEpoch - spawnCallEpoch
  void preEntryMs
  const spawnPerf = wrapperEntryAt - 40 // spawn 40ms before wrapperEntryAt in shared perf origin
  const parentTiming = { timeOrigin: parentTimeOrigin, spawnCallAt: spawnPerf, exitAt: exitAt + 0.4, closeAt: closeAtPerf }
  const workerMs = closeAtPerf - spawnPerf
  const worker = { index: 0, block: 1, round: 1, mode: 'ptc', status: 0, workerMs, samples, release: { wallMs: 30 }, parentTiming, error: null }
  return { worker, child, scriptEndAt }
}

test('partitionSpan covers span exactly without overlap and rejects overlapping siblings', () => {
  const leaves = partitionSpan({ name: 'root', group: 'g', start: 0, end: 100, children: [
    { name: 'a', group: 'ga', start: 10, end: 30 },
    { name: 'b', group: 'gb', start: 40, end: 50 },
  ], gapLabel: 'gaps', gapGroup: 'gapsGroup' })
  assert.deepEqual(leaves.map(l => [l.start, l.end]), [[0, 10], [10, 30], [30, 40], [40, 50], [50, 100]])
  assert.ok(Math.abs(leaves.reduce((s, l) => s + l.ms, 0) - 100) < 1e-9)
  assert.throws(() => partitionSpan({ name: 'root', start: 0, end: 20, children: [{ name: 'x', start: 0, end: 10 }, { name: 'y', start: 5, end: 15 }] }), /Overlapping sibling/)
})

test('analyzeWorker attributes dispose tail vs event-loop drain tail and reconciles legacy overhead exactly', () => {
  const a = analyzeWorker(makeFixture({ injectDisposeMs: 2500 }))
  assert.equal(a.complete, true)
  assert.ok(Math.abs(a.leaves.find(l => l.name === 'scope.dispose').ms - (20 + 2500)) < 1e-6)
  assert.ok(Math.abs(a.legacyOverheadAttribution.sumMs - a.overhead) < 1e-6)
  assert.equal(a.topLeaves[0].name, 'scope.dispose')

  const b = analyzeWorker(makeFixture({ injectDrainMs: 2500 }))
  assert.equal(b.complete, true)
  assert.ok(b.scriptEndDrainMs >= 2510 && b.scriptEndDrainMs <= 2510.001)
  assert.equal(b.topLeaves[0].name, 'eventLoop.drain')
  assert.ok(Math.abs(b.legacyOverheadAttribution.sumMs - b.overhead) < 1e-6)
})

test('analyzeWorker handles incomplete exit without throwing and summarizeWorkers aggregates', () => {
  const broken = makeFixture({ omitScriptEnd: true })
  broken.child.exitAt = null
  const rb = analyzeWorker(broken)
  assert.equal(rb.complete, false)
  const full1 = analyzeWorker(makeFixture({}))
  const full2 = { ...analyzeWorker(makeFixture({})), round: 2 }
  const summary = summarizeWorkers([full1, full2, rb])
  assert.equal(summary.workerCount, 3)
  assert.ok(summary.overhead.p95 >= summary.overhead.p50)
  assert.ok(summary.rounds['1'])
})
