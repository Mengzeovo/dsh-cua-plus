import assert from 'node:assert/strict'
import { isDeepStrictEqual as equal } from 'node:util'

export function explicit(messages, held) {
  const control = ['text1:118:down:0', 'text1:118:up:0']
  return {
    sameField: equal(messages.filter(m => m.includes(':118:')), control),
    originalTarget: equal(messages, [...control, 'text1:119:down:0', 'text1:119:up:0']),
    released: equal(held, []),
  }
}

export function cleanup(downs, afterError) {
  const f9 = messages => messages.filter(m => m.includes(':120:'))
  return {
    f9: equal(f9(downs), ['text2:120:down:0']) && equal(f9(afterError), ['text2:120:up:0']),
    noLateF8: ![...downs, ...afterError].some(m => m.includes(':119:')),
    reverse: equal(downs, ['text2:120:down:0', 'text2:13:down:0', 'text2:13:down:1']) &&
      equal(afterError, ['text2:13:up:1', 'text2:13:up:0', 'text2:120:up:0']),
  }
}

export const keys = events => events.filter(e => e.via === 'WindowMessage').map(e => e.value)
export function held(text, windowId) {
  const matches = [...text.matchAll(/^- Key "([^"]+)", appHandle "([^"]+)", windowId "([^"]+)" \(window input\)\./gm)]
  assert.equal(matches.length > 0, text.includes('CUA inputs are still held:'))
  assert.ok(matches.every(m => m[3] === windowId && m[2] === matches[0][2]))
  return matches.map(m => m[1])
}

export function checkSetup(events) {
  const shown = events.findIndex(e => e.via === 'Shown')
  assert.ok(shown >= 0)
  assert.deepEqual(events.slice(shown + 1).filter(e => e.field === 'focus'), [], 'setup observation disturbed focus')
}

// A bad setup is not a reproduced defect. Validate observations before scoring product behavior.
export function evaluate(p) {
  assert.match(p.title, /^dsh-cua keyboard [a-f0-9]{6}$/)
  assert.equal(p.window.title, p.title)
  const id = p.window.windowId
  assert.ok(p.tree.startsWith(`- [42/${id}] Window `) && p.tree.includes(p.title))
  assert.deepEqual(p.events.filter(e => e.via === 'Shown').map(e => e.value), ['keyboard'])
  const controls = Object.fromEntries(p.events.filter(e => e.via === 'Control').map(e => [e.field, e.hwnd]))
  assert.ok(controls.text1 && controls.text2 && controls.text1 !== controls.text2)
  for (const field of ['text1', 'text2']) assert.ok(p.tree.includes(`automationId="${field}Target"`))
  for (const [i, e] of p.events.entries()) {
    assert.equal(e.seq, i + 1)
    assert.equal(e.window, id)
    if (e.via === 'WindowMessage') assert.equal(e.hwnd, controls[e.value.split(':')[0]])
    if (e.via === 'GotFocus' || e.via === 'MouseDown') assert.equal(e.hwnd, controls[e.value])
  }
  const { actions: a } = p
  assert.deepEqual(a.map(x => x.label), ['text1', 'f7 down', 'f7 up', 'f8 down', 'text2', 'f8 up', 'f9 down', 'enter down', 'kp_enter down'])
  checkSetup(p.events.slice(0, a[0].before))
  for (const [i, x] of a.entries()) {
    assert.equal(x.result.dispatched, true)
    assert.notEqual(x.result.foregroundChanged, true)
    assert.deepEqual(x.result, JSON.parse(x.raw.split('\n')[0]))
    assert.deepEqual(x.held, held(x.raw, id))
    assert.ok(x.before >= (a[i - 1]?.end ?? 0) && x.before <= x.end && x.end <= p.events.length)
    const focus = i < 4 ? 'text1' : 'text2'
    const clicks = p.events.slice(x.before, x.end).filter(e => e.via === 'MouseDown')
    assert.deepEqual(clicks.map(e => e.value), i === 0 || i === 4 ? [focus] : [])
    assert.equal(p.events.slice(0, x.end).findLast(e => e.field === 'focus')?.value, focus)
    assert.ok(p.events.slice(x.before, x.end).filter(e => e.via === 'WindowMessage').every(e => e.focus === focus))
  }
  assert.deepEqual(p.events.slice(a[0].end).filter(e => e.field === 'focus').map(e => e.value), ['none', 'text2'])
  assert.match(p.failure, /Error: rc4_keyboard_cleanup_probe\b/)
  const before = keys(p.events.slice(0, a[5].end))
  const first = explicit(before, a[5].held)
  assert.deepEqual(p.explicit, first)
  const last = cleanup(keys(p.events.slice(a[5].end, a[8].end)), keys(p.events.slice(a[8].end)))
  return { ...first, ...last, reminders: equal(a.slice(0, 5).map(x => x.held), [[], ['f7'], [], ['f8'], ['f8']]),
    separateHolds: equal(a.slice(6).map(x => [...x.held].sort()), [['f9'], ['enter', 'f9'], ['enter', 'f9', 'kp_enter']]),
    finalEmpty: equal(held(p.final, id), []) }
}
