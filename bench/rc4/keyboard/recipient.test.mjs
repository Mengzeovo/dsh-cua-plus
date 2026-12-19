import assert from 'node:assert/strict'
import test from 'node:test'
import { checkFocus, evaluateRecipient, evaluateSteps, lifecycle, score } from './recipient-guard.mjs'

// Check the receipt evaluator only. These literals are not evidence of live behavior.
const firstDown = 'text1:119:down:0', firstUp = 'text1:119:up:0'
test('a repeated down incurs only one up; another up must fail without delivery', () => {
  const action = { raw: '{"error":"INPUT_NOT_HELD"}', messages: [], held: [] }
  const rejected = { error: 'INPUT_NOT_HELD' }
  assert.equal(score(action, rejected), true)
  assert.equal(score({ ...action, messages: [firstUp] }, rejected), false)
  assert.equal(score({ ...action, raw: '{"dispatched":false}' }, rejected), false)
  assert.equal(score({ ...action, raw: '{"error":"WINDOW_CHANGED"}' }, rejected), false)
  const released = { raw: '{"dispatched":true}', messages: [firstUp], held: [] }
  assert.equal(score(released, { message: firstUp }), true)
  assert.equal(score({ ...released, messages: [firstUp, firstUp] }, { message: firstUp }), false)
  assert.equal(score({ ...released, held: ['f8'] }, { message: firstUp }), false)
  assert.equal(score({ ...released, messages: [firstDown] }, { message: firstUp }), false)
})

test('each up consumes the most recent recipient, not the new focus or both records', () => {
  const p = { window: { windowId: '56' }, app: 'a', actions: [], events: [] }
  const step = (op, value, count) => {
    const before = p.events.length
    if (value) p.events.push({ via: 'WindowMessage', value })
    const raw = '{"dispatched":true}' + (count ? '\nCUA inputs are still held:' +
      '\n- Key "f8", appHandle "a", windowId "56" (window input).'.repeat(count) : '')
    p.actions.push({ op, raw, before, end: p.events.length })
  }
  step('down', firstDown, 1)
  step('down', 'text2:119:down:0', 2)
  step('up', 'text2:119:up:0', 1)
  step('up', firstUp, 0)
  const expected = [{ op: 'down', message: firstDown, count: 1 },
    { op: 'down', message: 'text2:119:down:0', count: 2 },
    { op: 'up', message: 'text2:119:up:0', count: 1 }, { op: 'up', message: firstUp }]
  assert.equal(evaluateSteps(p, expected), true)
  const change = fn => { const q = structuredClone(p); fn(q); return () => evaluateSteps(q, expected) }
  assert.equal(change(q => { q.events[2].value = firstUp })(), false)
  assert.equal(change(q => { q.actions[2].raw = q.actions[3].raw })(), false)
  assert.throws(change(q => { q.actions[2].raw = q.actions[2].raw.replace('56', '57') }))
  assert.throws(change(q => { q.actions[2].raw = q.actions[2].raw.replace('"a"', '"b"') }))
  assert.throws(change(q => { q.events.push(q.events[2]) }))
  assert.throws(change(q => { q.actions[3].before++ }))
})

test('invalid latest target must really disappear or move and cannot fall back to the older hold', () => {
  const gone = { via: 'Destroyed', hwnd: '27', field: 'text2', window: '56' }
  const created = { ...gone, via: 'Created', hwnd: '29' }
  const moved = { ...gone, via: 'Moved', window: '57' }
  const ids = { window: '56', sibling: '57', second: '27' }
  assert.equal(lifecycle('destroy', [gone], ids), null)
  assert.equal(lifecycle('rebuild', [gone, created], ids), '29')
  assert.equal(lifecycle('move', [moved], ids), null)
  assert.throws(() => lifecycle('move', [{ ...moved, window: '56' }], ids))
  assert.throws(() => lifecycle('move', [{ ...moved, hwnd: '29' }], ids))
  assert.throws(() => lifecycle('rebuild', [created], ids))
  assert.throws(() => lifecycle('destroy', [gone, created], ids))
  const invalid = { raw: '{"error":"WINDOW_CHANGED"}', messages: [], held: ['f8'] }
  const lost = { error: 'WINDOW_CHANGED', count: 1 }
  assert.equal(score(invalid, lost), true)
  assert.equal(score({ ...invalid, messages: [firstUp] }, lost), false)
  assert.equal(score({ ...invalid, held: [] }, lost), false)
})

test('ordinary typing after release must affect only the current edit without a transient focus switch', () => {
  const typed = [{ via: 'TextChanged', value: 'k', field: 'text2', window: '56', hwnd: '27', focus: 'text2' },
    { via: 'TextChanged', value: 'k4', field: 'text2', window: '56', hwnd: '27', focus: 'text2' }]
  const ids = { window: '56', first: '26', second: '27' }
  assert.equal(checkFocus('type', 'text2', typed, ids), true)
  assert.equal(checkFocus('type', 'text2', typed.slice(0, 1), ids), false)
  assert.equal(checkFocus('type', 'text2', [...typed, typed[1]], ids), false)
  assert.equal(checkFocus('type', 'text2', [{ ...typed[0], hwnd: '26' }, typed[1]], ids), false)
  assert.equal(checkFocus('up', 'text2', [{ field: 'focus', value: 'text1' }, { field: 'focus', value: 'text2' }], ids), false)
})

test('partial coverage cannot pass as K4', () => {
  assert.throws(() => evaluateRecipient({ cases: [] }), /missing recipient cases/)
})

test('focus transitions must identify the same edit and the same window, not just the label', () => {
  const ids = { window: '56', first: '26', second: '27' }
  const mouse = { via: 'MouseDown', value: 'text2', window: '56', hwnd: '27' }
  const focus = { ...mouse, via: 'GotFocus', field: 'focus' }
  assert.equal(checkFocus('text2', 'text2', [focus, mouse], ids), true)
  assert.throws(() => checkFocus('text2', 'text2', [{ ...focus, hwnd: '26' }, mouse], ids))
  assert.throws(() => checkFocus('text2', 'text2', [{ ...focus, window: '57' }, mouse], ids))
  assert.equal(checkFocus('otherUp', 'text2', [{ ...focus, window: '57' }], ids), false)
})
