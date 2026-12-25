import test from 'node:test'
import assert from 'node:assert/strict'
import { checkPrefix05, textTarget05 } from './guard05-contract.mjs'
import { guard05Sample } from './test-support/guard05-sample.mjs'

const id = 'rc4-01234567-89ab'
const { request: { windows, baseline } } = guard05Sample({ id })
function events() {
  const { streams } = guard05Sample({ id })
  streams.B.pop()
  return streams
}
test('05: require the first independent B receipt, continuous sequence and fresh foreground samples before write two', () => {
  const check = rows => checkPrefix05(id, windows, rows, 1, 5100, baseline)
  check(events())
  for (const corrupt of [s => s.B.pop(), s => s.B.push(s.B.at(-1)), s => s.B[2].hwnd++, s => s.B[2].windowHwnd++,
    s => s.B[2].pid++, s => s.B[2].valueHash = 'wrong', s => s.A[1].foregroundHwnd = 202, s => s.A[1].seq++,
    s => s.A[1].via = 'Click', s => s.B[1].via = 'Rebuilt', s => s.A.push({ ...s.A.at(-1), seq: 5, via: 'TextChanged' })]) {
    const s = events(); corrupt(s); assert.throws(() => check(s))
  }
  assert.throws(() => checkPrefix05(id, windows, events(), 1, 12000, baseline))
})

test('05: replay requires the first stable A prefix before any B event, not a later recovery', () => {
  const check = (s, proof = baseline) => checkPrefix05(id, windows, s, 1, 5100, proof)
  for (const corrupt of [
    s => s.A.pop(), s => s.A[3].tick = 509, s => s.A[0].foregroundPid++,
    s => s.A[1].foregroundPid = 0, s => s.B[1].foregroundPid++, s => s.B[0].tick = baseline.tick,
    s => s.A[2].field = 'buttonA', s => s.A[2].via = 'KeyDown',
    s => s.A.push({ ...s.A.at(-1), seq: 5, tick: 2030 }),
    s => s.A.push({ ...s.A.at(-1), seq: 5, tick: 550, foregroundHwnd: 42, foregroundPid: 303 }, { ...s.A.at(-1), seq: 6, tick: 570 }),
    s => s.A.unshift({ ...s.A[0], via: 'GotFocus', field: 'focus', seq: 0 }),
    s => { s.B.unshift({ ...s.B[0], via: 'GotFocus', field: 'focus', foregroundHwnd: 42 }); s.B.forEach((e, i) => { e.seq = i + 1 }) },
  ]) {
    const s = events(); corrupt(s); assert.throws(() => check(s))
  }
  assert.throws(() => check(events(), { ...baseline, stableSeq: 2 }))
  assert.throws(() => check(events(), null))
})

test('05: accept only the observed initial handoff; keep the pre-Shown focus and foreign samples', () => {
  const s = events(), start = s.A[0], foreign = { foregroundHwnd: 65796, foregroundPid: 303 }
  s.A.splice(0, 1, { ...start, ...foreign, field: 'focus', via: 'GotFocus', tick: 50 },
    { ...start, ...foreign, tick: 60 }, { ...s.A[1], ...foreign, tick: 70 },
    { ...start, field: 'foreground', via: 'Foreground', fromHwnd: 65796, toHwnd: 9001 })
  s.A.forEach((e, i) => { e.seq = i + 1 })
  const check = () => checkPrefix05(id, windows, s, 1, 5100, { firstSeq: 4, stableSeq: 7, tick: 530 })
  check()
  for (const [index, change] of [[0, { foregroundPid: 0 }], [1, { foregroundPid: 304 }], [2, { foregroundHwnd: 36 }],
    [2, { field: 'MouseDown', via: 'MouseDown' }], [3, { fromHwnd: 12 }], [3, { toHwnd: 12 }], [3, { field: 'focus', via: 'GotFocus' }]]) {
    const original = s.A[index]
    s.A[index] = { ...original, ...change }
    assert.throws(check)
    s.A[index] = original
  }
})

test('05: require unique writable textB on this observed B instance with the exact prior value', () => {
  const tree = '- [1/2] Edit valueWritable=true "textB" = "" automationId="textB" patterns=["Value"]'
  const state = { appHandle: 'app', windowId: windows.B.windowId, windows: [{ ...windows.B, isOnScreen: true }], tree, snapshotId: 'snap', truncated: false, hasUnreadableElements: false }
  assert.equal(textTarget05(state, windows.B, ''), '1/2')
  for (const delta of [{ tree: tree + '\n' + tree }, { tree: tree.replace('true', 'false') }, { windowId: '101' }, { truncated: true }, { windows: [] }]) {
    assert.throws(() => textTarget05({ ...state, ...delta }, windows.B, ''))
  }
  assert.throws(() => textTarget05(state, windows.B, 'other'))
})
