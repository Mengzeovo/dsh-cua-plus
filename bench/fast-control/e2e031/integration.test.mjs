import assert from 'node:assert/strict'
import test from 'node:test'
import { analyzeBatch, analyzeBatches } from './report.mjs'
import { counterexamples, exampleBatch } from './fixtures.mjs'

function timeline(rows) {
  const ids = { taskId: 'trial', batchId: 'batch', version: 'test' }
  const events = rows.map(([at, kind, data]) => ({ ...ids, at, kind, ...data }))
  const batch = { batchId: ids.batchId, version: ids.version, runs: [{ taskId: ids.taskId, mode: 'fixture', events }] }
  return analyzeBatch(batch, ids.version).runs[0]
}

test('overlapping outer calls do not double-charge the clock, or imply a second plan', () => {
  const result = timeline([
    [10, 'accepted'],
    [15, 'request.start', { requestId: 'p', role: 'main', phase: 'plan', source: 'fixture', inputBytes: 0 }],
    [25, 'request.end', { requestId: 'p' }],
    [30, 'tool.start', { toolId: 'a', requestId: 'p', inputBytes: 10 }],
    [40, 'tool.start', { toolId: 'b', requestId: 'p', inputBytes: 12 }],
    [50, 'tool.end', { toolId: 'b', outputBytes: 13 }],
    [55, 'tool.end', { toolId: 'a' }],
  ])
  assert.equal(result.durations.busyMs, 35)
  assert.equal(result.durations.toolMs, 25)
  assert.equal(result.counts.main, 1)
  assert.equal(result.counts.tools, 2)
  assert.equal(result.bytes.requestInput, 0)
  assert.equal(result.bytes.toolInput, 22)
  assert.equal(result.bytes.toolOutput, null)
  assert.equal(result.complete, false)
  assert.equal(result.answerMs, null)
})

test('a report must follow all dispatched work and its own answer must be last', () => {
  for (const fault of ['earlyReport', 'wrongAnswer', 'foreign', 'orphanReplan', 'sameTickAfterTool']) {
    const batch = exampleBatch()
    const events = batch.runs[0].events
    if (fault === 'earlyReport') {
      const [end] = events.splice(events.findIndex(e => e.kind === 'tool.end' && e.toolId === 'form'), 1)
      events.splice(-2, 0, { ...end, at: 345 })
    } else if (fault === 'wrongAnswer') events.at(-1).requestId = 'plan'
    else if (fault === 'orphanReplan') events.splice(events.findIndex(e => e.kind === 'handoff'), 1)
    else if (fault === 'foreign') events[3].batchId = 'different'
    else {
      const i = events.findIndex(e => e.kind === 'tool.end')
      const [read] = events.splice(i - 1, 1)
      events.splice(i, 0, { ...read, at: events[i - 1].at })
    }
    if (['foreign', 'wrongAnswer', 'sameTickAfterTool'].includes(fault)) assert.throws(() => analyzeBatch(batch, 'fixture-v1'))
    else assert.equal(analyzeBatch(batch, 'fixture-v1').runs[0].complete, false, fault)
  }
})

test('no planning or reporting evidence is unknown, not a proven zero-request run', () => {
  const batch = exampleBatch()
  const run = batch.runs[1]
  run.events = run.events.filter(e => e.kind === 'accepted' || e.toolId)
  for (const event of run.events) delete event.requestId
  const result = analyzeBatch(batch, 'fixture-v1').runs[1]
  assert.equal(result.verified, true)
  assert.equal(result.complete, false)
  assert.equal(result.counts.main, null)
  assert.equal(result.durations.mainMs, null)
  assert.equal(result.bytes.requestInput, null)
  assert.equal(result.durations.planningMs, null)
  assert.equal(result.durations.reportingMs, null)
})

test('an old task token in a new batch cannot prove fresh delivery', () => {
  const batch = exampleBatch()
  const copy = exampleBatch()
  copy.batchId = 'changed'
  for (const run of copy.runs) for (const event of run.events) event.batchId = copy.batchId
  assert.throws(() => analyzeBatches([batch, copy], 'fixture-v1'))
})

test('a failed task can still have a timed final answer; never promote it to a completed result', () => {
  const batch = exampleBatch()
  batch.runs = [counterexamples().unknownAfterConfirm]
  const [result] = analyzeBatch(batch, 'fixture-v1').runs
  assert.equal(result.verified, false)
  assert.equal(result.complete, false)
  assert.equal(result.receiptMs, null)
  assert.equal(result.answerMs, 280)
  assert.equal(result.durations.unattributedMs, 40)
})

test('handoff ends the tool even at the same timestamp and cannot be counted twice', () => {
  for (const fault of ['duplicate', 'lateAction']) {
    const batch = exampleBatch()
    const events = batch.runs[0].events
    const i = events.findIndex(e => e.kind === 'handoff')
    if (fault === 'duplicate') events.splice(i, 0, { ...events[i] })
    else {
      const first = events.findIndex(e => e.toolId === 'form' && e.kind === 'observe')
      const [, write, read] = events.splice(first, 3)
      events.splice(i + 1, 0, ...[write, read].map(e => ({ ...e, toolId: 'probe', at: 210 })))
    }
    assert.throws(() => analyzeBatch(batch, 'fixture-v1'), fault)
  }
})
