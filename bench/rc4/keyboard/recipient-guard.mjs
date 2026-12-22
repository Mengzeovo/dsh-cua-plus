import assert from 'node:assert/strict'
import { isDeepStrictEqual as equal } from 'node:util'
import { held, keys, checkSetup } from './guard.mjs'

// A delivery and its resulting debt must both be correct at this exact step.
export function score({ raw, messages, held }, { message, error, count = 0 }) {
  const result = JSON.parse(raw.split('\n')[0])
  const resultOK = error ? equal(result, { error }) : result.dispatched === true && !result.error
  return resultOK && result.foregroundChanged !== true && equal(messages, message ? [message] : []) &&
    equal(held, Array(count).fill('f8'))
}

function debts(raw, p, peer) {
  const result = held(raw, p.window.windowId)
  const handles = [...raw.matchAll(/^- Key .+, appHandle ("[^"]+"),/gm)].map(m => JSON.parse(m[1]))
  assert.deepEqual(handles, Array(result.length).fill(peer ? p.peerApp : p.app))
  return result
}

// Cover the entire event stream once, including the last quiet observation.
export function evaluateSteps(p, expected) {
  assert.deepEqual(p.actions.map(x => x.op), expected.map(x => x.op))
  let cursor = 0, ok = true
  for (const [i, action] of p.actions.entries()) {
    const { before, end, raw, op } = action
    assert.equal(before, cursor)
    assert.ok(Number.isInteger(end) && end >= before && end <= p.events.length)
    cursor = end
    const messages = keys(p.events.slice(before, end))
    const actual = { raw, messages, held: debts(raw, p, op === 'peerUp') }
    if (!score(actual, expected[i])) ok = false
  }
  assert.equal(cursor, p.events.length)
  return ok
}

// Lifecycle evidence must identify the *old* HWND, even when a new edit has the same name.
export function lifecycle(op, events, { window, sibling, second }) {
  const changes = events.filter(e => ['Created', 'Destroyed', 'Moved'].includes(e.via))
    .map(({ via, field, hwnd, window }) => [via, field, hwnd, window])
  const want = []
  if (op === 'move') want.push(['Moved', 'text2', second, sibling])
  if (op === 'destroy' || op === 'rebuild') want.push(['Destroyed', 'text2', second, window])
  if (op === 'restore' || op === 'rebuild') {
    const next = changes.at(-1)?.[2]
    assert.match(next ?? '', /^[1-9][0-9]*$/)
    want.push(['Created', 'text2', next, window])
  }
  assert.deepEqual(changes, want)
  return !changes.length ? second : changes.at(-1)[0] === 'Created' ? changes.at(-1)[2] : null
}

export function checkFocus(op, focus, events, { first, second, window }) {
  const edit = op === 'text1' || op === 'text2'
  const button = ['destroy', 'restore', 'rebuild', 'move'].includes(op)
  // Focus changes caused by a key action are product failures, not setup/observation errors.
  if (!edit && !button && events.some(e => e.field === 'focus')) return false
  for (const e of events.filter(e => e.via === 'GotFocus')) {
    assert.ok(e.value === 'text1' || e.value === 'text2')
    assert.equal(e.window, window)
    assert.equal(e.hwnd, e.value === 'text1' ? first : second)
  }
  const clicks = events.filter(e => e.via === 'MouseDown').map(e => [e.value, e.window, e.hwnd])
  assert.deepEqual(clicks, edit ? [[op, window, op === 'text1' ? first : second]] : [])
  assert.deepEqual(events.filter(e => e.via === 'Click').map(e => [e.value, e.window]), button ? [[op, window]] : [])
  const text = events.filter(e => e.via === 'TextChanged').map(e => [e.field, e.value, e.window, e.hwnd, e.focus])
  return equal(text, op === 'type' ? [['text2', 'k', window, second, focus], ['text2', 'k4', window, second, focus]] : [])
}

const edit = (op, count = 0) => ({ op, count })
const down = (to, count) => ({ op: 'down', message: `${to}:119:down:0`, count })
const up = (to, count = 0) => ({ op: 'up', message: `${to}:119:up:0`, count })
const denied = (op, count = 0) => ({ op, error: 'INPUT_NOT_HELD', count })
const first = [edit('text1'), down('text1', 1)]
const both = [...first, edit('text2', 1), down('text2', 2), edit('text1', 2)]
const lost = op => [...both, edit(op, 2), edit('text1', 2), { op: 'up', error: 'WINDOW_CHANGED', count: 1 },
  up('text1'), ...(op === 'destroy' ? [edit('restore')] : [])]
const expectedCases = {
  typing: [...first, edit('text2', 1), up('text1'), edit('type')],
  repeated: [...first, down('text1', 1), up('text1'), denied('up')],
  lifo: [...both, up('text2', 1), up('text1')],
  peer: [...first, denied('peerUp'), up('text1')],
  destroy: lost('destroy'), rebuild: lost('rebuild'), move: lost('move'),
  window: [...first, denied('otherUp', 1), up('text1')],
  reuse: [...first, up('text1')],
}

export const imageNames = [...Object.keys(expectedCases), ...Array.from({ length: 5 }, (_, i) => `typing-${i}`)]

export function evaluateRecipient(p) {
  assert.deepEqual(p.cases.map(c => c.name), Object.keys(expectedCases), 'missing recipient cases')
  assert.match(p.title, /^dsh-cua recipient [a-f0-9]{6}$/)
  assert.equal(p.window.title, p.title)
  assert.equal(p.sibling.title, 'Sibling ' + p.title.slice(-6))
  assert.notEqual(p.window.windowId, p.sibling.windowId)
  assert.ok(p.app && p.peerApp && p.peerApp !== p.app)
  assert.deepEqual(p.peerWindow, { title: p.title, windowId: p.window.windowId })
  const ids = { window: p.window.windowId, sibling: p.sibling.windowId }
  const setup = p.events.slice(0, p.cases[0].actions[0].before)
  checkSetup(setup)
  assert.deepEqual(keys(setup), [])
  assert.deepEqual(setup.filter(e => e.via === 'Shown').map(e => [e.value, e.window]), [['recipient', ids.window]])
  assert.deepEqual(setup.filter(e => e.via === 'Sibling').map(e => [e.value, e.window]), [[p.sibling.title, ids.sibling]])
  const edits = setup.filter(e => e.via === 'Control')
  assert.deepEqual(edits.map(e => [e.field, e.window]), [['text1', ids.window], ['text2', ids.window]])
  ids.first = edits[0].hwnd
  ids.second = edits[1].hwnd
  assert.ok(ids.first && ids.second && ids.first !== ids.second)
  for (const [i, e] of p.events.entries()) assert.equal(e.seq, i + 1)
  const verdict = {}
  let cursor = setup.length
  for (const { name, actions, failure, final, end } of p.cases) {
    const start = cursor
    const expected = expectedCases[name]
    assert.deepEqual(actions.map(x => x.op), expected.map(x => x.op))
    let observations = true
    for (const [i, step] of actions.entries()) {
      const { op, before, end, observation } = step
      assert.equal(before, cursor)
      assert.ok(Number.isInteger(step.observedAt) && step.observedAt >= before && step.observedAt <= end)
      assert.ok(!p.events.slice(step.observedAt, end).some(e => e.field === 'focus'), 'observation disturbed focus')
      if (op.startsWith('text') || ['destroy', 'restore', 'rebuild', 'move'].includes(op)) {
        const target = op.startsWith('text') ? op + 'Target' : op
        assert.ok(step.tree.startsWith(`- [42/${ids.window}] Window `) && step.tree.includes(p.title))
        assert.ok(step.tree.includes(`automationId="${target}"`))
      }
      const events = p.events.slice(before, end)
      ids.second = lifecycle(op, events, ids)
      const focus = p.events.slice(0, end).findLast(e => e.field === 'focus')?.value
      if (!checkFocus(op, focus, events, ids)) observations = false
      if (op.startsWith('text')) assert.equal(focus, op)
      if (op === 'type') assert.equal(focus, 'text2')
      for (const e of events.filter(e => e.via === 'WindowMessage')) {
        const target = e.value.split(':')[0]
        if (e.window !== ids.window || e.hwnd !== (target === 'text1' ? ids.first : ids.second) || e.focus !== focus) observations = false
      }
      // The owner's observation must still show its original hold after the peer is refused.
      const count = op === 'peerUp' ? 1 : expected[i].count ?? 0
      if (!equal(debts(observation, p, false), Array(count).fill('f8'))) observations = false
      cursor = end
    }
    const delivered = evaluateSteps({ ...p, events: p.events.slice(start, cursor),
      actions: actions.map(x => ({ ...x, before: x.before - start, end: x.end - start })) }, expected)
    assert.match(failure, /Error: rc4_recipient_cleanup_probe\b/)
    assert.ok(Number.isInteger(end) && end >= cursor && end <= p.events.length)
    const after = p.events.slice(cursor, end)
    const clean = after.length === 0 && debts(final, p, false).length === 0
    verdict[name] = delivered && observations && clean
    cursor = end
  }
  assert.equal(cursor, p.events.length)
  return verdict
}
