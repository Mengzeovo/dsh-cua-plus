import assert from 'node:assert/strict'
import { isDeepStrictEqual as equal } from 'node:util'

export const operations = ['origin', 'left:down', 'outside', 'left:up', 'left:up']
export const imageNames = ['before', 'after']
export const sampleCount = () => 7 + 2 * operations.length

export function held(text, windowId) {
  const rows = [...text.matchAll(/^- Mouse (left|right|middle), appHandle "([^"]+)", windowId "([^"]+)" \(window input\)\./gm)]
  assert.equal(rows.length > 0, text.includes('CUA inputs are still held:'))
  assert.ok(rows.every(r => r[3] === windowId))
  return rows.map(r => r[1])
}

export function evaluate(p) {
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
  assert.deepEqual(p.steps.map(s => s.op), operations)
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
