import assert from 'node:assert/strict'
import { test } from 'node:test'
import { counterexamples, exampleBatch } from './fixtures.mjs'
import { analyzeBatch, analyzeBatches } from './report.mjs'

const expectedVersion = 'fixture-v1'
const failures = counterexamples()

function checkFields(actual, fields) {
  for (const [key, expected] of Object.entries(fields)) assert.deepEqual(actual[key], expected, key)
}

test('one plan can launch two tools; only a new request after handoff adds a replan', () => {
  const result = analyzeBatch(exampleBatch(), expectedVersion)
  checkFields(result, { batchId: 'offline-031', version: expectedVersion })
  assert.equal(result.runs.length, 2)
  const [a, b] = result.runs
  checkFields(a, { taskId: 'A', verified: true, complete: true, receiptMs: 200, answerMs: 280 })
  checkFields(a.counts, { main: 3, aux: 1, stub: 0, tools: 3, actions: 4, observations: 7 })
  // 110–150, 155–175, 180–240 (probe + judge + replan), 245–330, 340–375.
  checkFields(a.durations, { mainMs: 100, auxMs: 30, toolMs: 135, busyMs: 240, unattributedMs: 40, executionMs: 175 })
  checkFields(a.bytes, { requestInput: 380, requestOutput: 38, toolInput: 18, toolOutput: 180, observations: 800 })

  // One program, no handoff; receipt and the final read share a timestamp.
  checkFields(b, { taskId: 'B', verified: true, complete: true, receiptMs: 105, answerMs: 170 })
  checkFields(b.counts, { main: 2, aux: 0, stub: 0, tools: 1, actions: 4, observations: 5 })
  checkFields(b.durations, { mainMs: 65, auxMs: 0, toolMs: 85, busyMs: 150, unattributedMs: 20, executionMs: 85 })
  checkFields(b.bytes, { requestInput: 240, requestOutput: 24, toolInput: 7, toolOutput: 70, observations: 600 })
})

function analyze(run) {
  const batch = exampleBatch()
  batch.runs = [run]
  return analyzeBatch(batch, expectedVersion).runs[0]
}

test('no new main request can be inferred from a handoff or the end of a tool', () => {
  const result = analyze(failures.handoffOnly)
  checkFields(result, { verified: false, complete: false, receiptMs: null, answerMs: null })
  checkFields(result.counts, { main: 1, aux: 1, tools: 2, actions: 0, observations: 2 })
})

test('a later replan cannot substitute for the missing initial plan', () => {
  const result = analyze(failures.missingPlan)
  checkFields(result, { verified: true, complete: false })
  assert.equal(result.counts.main, 2)
})

for (const [name, main] of [['missingReport', 2], ['missingAnswer', 3]]) {
  test(`${name}: independent receipt cannot prove an answer was delivered`, () => {
    const result = analyze(failures[name])
    checkFields(result, { verified: true, complete: false, receiptMs: 200, answerMs: null })
    assert.equal(result.counts.main, main)
  })
}

for (const [name, actions, observations] of [
  ['staleReceipt', 4, 7],
  ['missingReadback', 4, 6],
  ['misorderedReadback', 4, 7],
  ['wrongAtConfirmation', 4, 7],
  ['wrongButton', 4, 7],
  ['thirdDenied', 2, 5],
  ['cancelled', 2, 5],
  ['unknownAfterConfirm', 4, 7],
  ['replayedAfterConfirm', 8, 11],
]) {
  test(`${name}: reject the business result and preserve actual activity counts`, () => {
    const result = analyze(failures[name])
    checkFields(result, { verified: false, complete: false, receiptMs: null })
    assert.ok(result.reason)
    checkFields(result.counts, { actions, observations })
  })
}

test('a no-model execution reports only the execution interval, not end-to-end time', () => {
  const [, run] = exampleBatch().runs
  run.mode = 'execution'
  run.events = run.events.filter(e => e.toolId)
  for (const event of run.events) delete event.requestId
  const result = analyze(run)
  checkFields(result, { verified: true, complete: false, receiptMs: null, answerMs: null })
  checkFields(result.counts, { main: 0, aux: 0, stub: 0, tools: 1, actions: 4, observations: 5 })
  assert.equal(result.durations.executionMs, 85)
})

test('a stub still occupies time but does not count as a model request', () => {
  const [run] = exampleBatch().runs
  run.events.find(e => e.role === 'aux').source = 'stub'
  const result = analyze(run)
  checkFields(result.counts, { main: 3, aux: 0, stub: 1 })
  assert.equal(result.durations.busyMs, 240)
})

test('one missing length makes that channel unknown; explicit zeros remain zero', () => {
  const [run] = exampleBatch().runs
  delete run.events.find(e => e.kind === 'request.end').outputBytes
  delete run.events.find(e => e.kind === 'observe').outputBytes
  for (const event of run.events) if (event.kind === 'tool.start') event.inputBytes = 0
  checkFields(analyze(run).bytes, {
    requestInput: 380, requestOutput: null, toolInput: 0, toolOutput: 180, observations: null,
  })
})

test('validate the independent version pin and reject a duplicate task', () => {
  assert.throws(() => analyzeBatch(exampleBatch()))
  assert.throws(() => analyzeBatch(exampleBatch(), ''))
  assert.throws(() => analyzeBatch(exampleBatch(), 'other-version'))
  const batch = exampleBatch()
  batch.runs.push(structuredClone(batch.runs[0]))
  assert.throws(() => analyzeBatch(batch, expectedVersion))
})

test('duplicate batch IDs are refused even if their task IDs are disjoint', () => {
  const batch = exampleBatch()
  const [a, b] = batch.runs.map(run => ({ ...batch, runs: [run] }))
  assert.equal(analyzeBatches([a], expectedVersion).length, 1)
  assert.equal(analyzeBatches([b], expectedVersion).length, 1)
  assert.throws(() => analyzeBatches([a, b], expectedVersion))
})

test('reject misbound or out-of-order evidence rather than silently sorting or counting it', () => {
  for (const patch of [{ taskId: 'B' }, { batchId: 'elsewhere' }, { version: 'other' }, { at: 99 }]) {
    const [run] = exampleBatch().runs
    Object.assign(run.events.find(e => e.kind === 'observe'), patch)
    assert.throws(() => analyze(run), JSON.stringify(patch))
  }
  const [missing] = exampleBatch().runs
  delete missing.events.find(e => e.kind === 'write').toolId
  assert.throws(() => analyze(missing))
})

test('a handoff may follow its tool.end at the same time but cannot name an earlier tool', () => {
  const [run] = exampleBatch().runs
  const i = run.events.findIndex(e => e.kind === 'handoff')
  const [handoff, end] = run.events.slice(i, i + 2)
  run.events.splice(i, 2, end, handoff)
  assert.equal(analyze(run).complete, true)
  const [stale] = exampleBatch().runs
  stale.events.find(e => e.kind === 'handoff').toolId = 'scan'
  assert.throws(() => analyze(stale))
})

test('an explicit answer must name its own report request', () => {
  const [misbound] = exampleBatch().runs
  misbound.events.at(-1).requestId = 'plan'
  assert.throws(() => analyze(misbound))
  const [missing] = exampleBatch().runs
  delete missing.events.at(-1).requestId
  assert.throws(() => analyze(missing))
})

test('an answer before report.end is invalid even within one millisecond', () => {
  for (const at of [370, 375]) {
    const [run] = exampleBatch().runs
    const answer = run.events.pop()
    run.events.splice(-1, 0, { ...answer, at })
    assert.throws(() => analyze(run), `answer at ${at}`)
  }
})

test('an imported fixture cannot declare itself a real host measurement', () => {
  const [run] = exampleBatch().runs
  run.mode = 'real'
  assert.throws(() => analyze(run))
})
