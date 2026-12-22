import assert from 'node:assert/strict'
import { isDeepStrictEqual as equal } from 'node:util'

const capture = ['origin', 'left:down', 'outside', 'left:up', 'left:up']
const buttons = [
  'origin', 'right:up', // minimal unheld up, no capture or prior down
  ...capture,
  'origin', 'middle:down', 'outside', 'middle:up',
  'origin', 'right:down', 'outside', 'right:up',
  'origin', 'left:down', 'middle:down', 'outside', 'right:down', 'left:up',
  'origin', 'middle:up', 'outside', 'right:up', 'outside',
  'middle:down', 'middle:up',
]
export const operations = feature => ['mouse-buttons', 'dispatch-buttons', 'partial-buttons', 'v022-buttons'].includes(feature) ? buttons : capture
export const imageNames = ['before', 'after']
export const sampleCount = feature => 7 + 2 * operations(feature).length

export function held(text, windowId) {
  const rows = [...text.matchAll(/^- Mouse (left|right|middle), appHandle "([^"]+)", windowId "([^"]+)" \(window input\)\./gm)]
  assert.equal(rows.length > 0, text.includes('CUA inputs are still held:'))
  assert.ok(rows.every(r => r[3] === windowId))
  return rows.map(r => r[1])
}

export function evaluate(p, feature) {
  assert.match(p.title, /^dsh-cua mouse [a-f0-9]{6}$/)
  assert.equal(p.title, p.window.title)
  const id = p.window.windowId
  assert.ok(p.tree.startsWith(`- [42/${id}] Window `) && p.tree.includes(p.title))
  const pads = p.events.filter(e => e.via === 'Control')
  assert.deepEqual(pads.map(e => e.field), ['origin', 'outside'])
  assert.notEqual(pads[0].hwnd, pads[1].hwnd)
  for (const [i, e] of p.events.entries()) {
    assert.equal(e.seq, i + 1)
    assert.equal(e.window, id)
    assert.equal(e.pointer, pads[0].pointer)
  }
  assert.deepEqual(p.steps.map(s => s.op), operations(feature))
  if (['mouse-buttons', 'dispatch-buttons', 'partial-buttons', 'v022-buttons'].includes(feature)) return checkButtons(p, pads)
  const inputs = p.steps.map(s => held(s.observation, id))
  const events = p.events.filter(e => e.via === 'Mouse' && e.value !== 'move')
  const rows = events.map(e => [e.value, e.hwnd, e.x, e.y, e.mask])
  const result = p.steps.map(s => JSON.parse(s.raw.split('\n')[0]))
  return {
    capture: equal(rows, [['left:down', pads[0].hwnd, pads[0].x + 80, pads[0].y + 46, 1],
      ['left:up', pads[0].hwnd, pads[1].x + 80, pads[1].y + 46, 0]]),
    dispatched: result.slice(0, 4).every(x => x.dispatched === true),
    duplicate: result[4].error === 'INPUT_NOT_HELD',
    reminders: equal(inputs, [[], ['left'], ['left'], [], []]) && equal(held(p.final, id), []),
  }
}

function checkButtons(p, pads) {
  const id = p.window.windowId
  const mask = { left: 1, middle: 16, right: 2 }
  const holds = new Set()
  const result = { unheld: true, capture: true, mask: true, reminders: true, movement: true }
  let position, recipient, end = 3
  for (const step of p.steps) {
    assert.equal(step.before, end)
    assert.ok(step.end >= end && step.end <= p.events.length)
    const events = p.events.slice(end, step.end)
    end = step.end
    const [kind, dir] = step.op.split(':')
    const action = JSON.parse(step.raw.split('\n')[0])
    assert.notEqual(action.foregroundChanged, true)
    if (!dir) {
      position = pads.find(pad => pad.field === kind)
      if (!holds.size) recipient = position
      result.movement &&= action.hoverRoute === 'window-message' && action.systemPointerMoved === false
    }
    const reject = dir === 'up' && !holds.has(kind)
    if (dir === 'down') holds.add(kind)
    if (dir === 'up') holds.delete(kind)
    if (reject) result.unheld &&= action.error === 'INPUT_NOT_HELD' && !events.length
    else {
      const e = events[0]
      result.capture &&= action.dispatched === true && events.length === 1 &&
        e.via === 'Mouse' && e.hwnd === recipient.hwnd && e.value === (dir ? step.op : 'move') &&
        e.x === position.x + 80 && e.y === position.y + 46
      result.mask &&= e?.mask === [...holds].reduce((n, name) => n | mask[name], 0)
    }
    result.reminders &&= [step.raw, step.observation].every(text => equal(held(text, id), [...holds]))
  }
  result.finalEmpty = !holds.size && !held(p.final, id).length && end === p.events.length
  return result
}
