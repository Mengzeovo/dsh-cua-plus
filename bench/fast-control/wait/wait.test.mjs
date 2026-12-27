import test from 'node:test'
import assert from 'node:assert/strict'
import { createFormRunner } from '../../../fast-control/forms/task.mjs'
import { trial } from './trial.mjs'

test('F: a field appearing after 250 ms is not filled early and is confirmed once by 300 ms', async () => {
  const t = await trial(createFormRunner, { fieldMs: 250 })
  assert.equal(t.result.outcome, 'verified')
  assert.equal(t.received, 'case-0001')
  assert.deepEqual(t.writes, ['setValue', 'invoke'])
  assert.ok(t.waitMs >= 250 && t.waitMs <= 300, 'wait ms: ' + t.waitMs)
  assert.ok(t.result.observations <= 8)
})

test('F: a late receipt is observed without a second confirmation', async () => {
  const t = await trial(createFormRunner, { receiptMs: 10 })
  assert.equal(t.result.outcome, 'verified')
  assert.equal(t.received, 'case-0001')
  assert.deepEqual(t.writes, ['setValue', 'invoke'])
  assert.ok(t.waitMs >= 10 && t.waitMs <= 50, 'wait ms: ' + t.waitMs)
  assert.equal(t.result.observations, 5)
})

test('F: a missing receipt times out as unknown, preserving the single delivered confirmation', async () => {
  const t = await trial(createFormRunner, { receiptMs: Infinity, timeoutMs: 2000 })
  assert.equal(t.result.outcome, 'unknown')
  assert.equal(t.result.reason, 'TIMEOUT')
  assert.equal(t.waitMs, 2000)
  assert.ok(t.readsAt.at(-1) < 2000)
  assert.equal(t.result.guardDisarmed, true)
  assert.equal(t.received, 'case-0001')
  assert.deepEqual(t.writes, ['setValue', 'invoke'])
})

test('F: missing receipt with a long deadline must stop on the observation cap without replay', async () => {
  const t = await trial(createFormRunner, { receiptMs: Infinity, timeoutMs: 15000 })
  assert.equal(t.result.outcome, 'unknown')
  assert.equal(t.result.reason, 'OBSERVATION_LIMIT')
  assert.equal(t.result.observations, 80)
  assert.equal(t.readsAt.length, 80)
  assert.equal(t.result.guardDisarmed, true)
  assert.equal(t.received, 'case-0001')
  assert.deepEqual(t.writes, ['setValue', 'invoke'])
  assert.equal(t.result.modelCalls, 0)
})

test('F: a synthetic shifted clock catches a receipt at 250 ms but misses the 3 s boundary', async () => {
  for (const [receiptMs, waitMs] of [[250, 250], [3000, 3050]]) {
    const t = await trial(createFormRunner, { receiptMs, intervals: [50, 100] })
    assert.equal(t.result.outcome, 'verified')
    assert.deepEqual(t.writes, ['setValue', 'invoke'])
    assert.equal(t.received, 'case-0001')
    assert.equal(t.waitMs, waitMs)
  }
})
