import test from 'node:test'
import assert from 'node:assert/strict'
import { explicit } from './guard.mjs'

// Literal traces at the receipt boundary; not a substitute for a live target.
const f7 = ['text1:118:down:0', 'text1:118:up:0']
const f8 = [...f7, 'text1:119:down:0', 'text1:119:up:0']
const downs = ['text2:120:down:0', 'text2:13:down:0', 'text2:13:down:1']
const ups = ['text2:13:up:1', 'text2:13:up:0', 'text2:120:up:0']
test('explicit release is checked before any cleanup; stale holds and wrong recipients are independent', () => {
  assert.deepEqual(explicit(f8, []), { sameField: true, originalTarget: true, released: true })
  assert.equal(explicit(f8, ['f8']).released, false)
  assert.equal(explicit([...f8.slice(0, 3), 'text2:119:up:0'], []).originalTarget, false)
  assert.equal(explicit([...f8, f8[3]], []).originalTarget, false)
  assert.equal(explicit([...f7, ...f8], []).sameField, false)
})

import { cleanup } from './guard.mjs'
test('F9 recovery does not excuse missing keypad release, wrong order or a delayed F8', () => {
  assert.deepEqual(cleanup(downs, ups), { f9: true, noLateF8: true, reverse: true })
  const red = cleanup(downs, [...ups.slice(1), 'text1:119:up:0'])
  assert.deepEqual(red, { f9: true, noLateF8: false, reverse: false })
  assert.equal(cleanup(downs, [ups[1], ups[0], ups[2]]).reverse, false)
  assert.equal(cleanup(downs, [...ups, ups[2]]).f9, false)
  assert.equal(cleanup(downs, [ups[1], ups[1], ups[2]]).reverse, false)
})

import { checkSetup } from './guard.mjs'
test('an observation that changes focus even before the first click invalidates the run', () => {
  const shown = [{ via: 'GotFocus', field: 'focus', value: 'text1' }, { via: 'Shown' }]
  checkSetup(shown)
  const moved = [...shown, { via: 'LostFocus', field: 'focus', value: 'none' }, { via: 'GotFocus', field: 'focus', value: 'text2' }]
  assert.throws(() => checkSetup(moved))
  assert.throws(() => checkSetup([...moved, { via: 'GotFocus', field: 'focus', value: 'text1' }]))
})
