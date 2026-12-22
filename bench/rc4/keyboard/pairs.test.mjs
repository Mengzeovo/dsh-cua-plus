import test from 'node:test'
import assert from 'node:assert/strict'
import { scorePair } from './pairs.mjs'
import { scenario } from '../host/scenarios.mjs'

test('K2 uses a clean task-05 candidate, never the fixed sample, another branch or a caller ref', () => {
  assert.deepEqual(scenario('enter-pairs'), { ...scenario('enter-keyboard'), pairs: true })
  for (const invalid of ['enter-pairs main', 'enter-pairs/HEAD', 'enter-pairs --patch x']) assert.throws(() => scenario(invalid))
})

test('one explicit normal up leaves keypad held and its VK high; dispatch alone is not evidence', () => {
  const expected = { keys: ['13:up:0'], held: ['kp_enter'], enter: true }
  const actual = { result: { dispatched: true }, messages: ['13:up:0'], held: ['kp_enter'], state: [[1, 0]] }
  assert.ok(scorePair(actual, expected))
  for (const mutation of [{ messages: [] }, { messages: ['13:up:1'] }, { messages: ['13:up:0', '13:up:0'] },
    { held: [] }, { state: [[0, 0]] }, { result: { dispatched: false } }]) {
    assert.equal(scorePair({ ...actual, ...mutation }, expected), false)
  }
})
