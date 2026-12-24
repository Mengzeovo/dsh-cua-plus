import test from 'node:test'
import assert from 'node:assert/strict'
import { checkPrefix05, textTarget05, values05 } from './guard05-contract.mjs'
import { tokenHash } from '../interference/lab-unattended/t1-guard.mjs'

const id = 'rc4-01234567-89ab'
const windows = {
  A: { hwnd: 101, windowId: '101', title: 'D5A ' + id, pid: 11 },
  B: { hwnd: 202, windowId: '202', title: 'D5B ' + id, pid: 22 },
}
function events() {
  const e = (role, seq, field, via) => ({ role, seq, pid: windows[role].pid, title: windows[role].title, field, via,
    tick: 8000 + seq, wall: 7000 + seq, hwnd: windows[role].hwnd, windowHwnd: windows[role].hwnd, foregroundHwnd: 101, controlHwnd: role === 'B' ? 222 : 0 })
  const init = role => [e(role, 1, 'ready', 'Shown'), e(role, 2, 'pulse', 'Sample')]
  const token = values05(id)[0]
  return { A: init('A'), B: [...init('B'), { ...e('B', 3, 'textB', 'TextChanged'), hwnd: 222, valueHash: tokenHash(token), valueLen: token.length }] }
}
test('05: require the first independent B receipt, continuous sequence and fresh foreground samples before write two', () => {
  const check = rows => checkPrefix05(id, windows, rows, 1, 7100)
  check(events())
  for (const corrupt of [s => s.B.pop(), s => s.B.push(s.B.at(-1)), s => s.B[2].hwnd++, s => s.B[2].windowHwnd++,
    s => s.B[2].pid++, s => s.B[2].valueHash = 'wrong', s => s.A[1].foregroundHwnd = 202, s => s.A[1].seq++,
    s => s.A[1].via = 'Click', s => s.B[1].via = 'Rebuilt', s => s.A.push({ ...s.A[1], seq: 3, via: 'TextChanged' })]) {
    const s = events(); corrupt(s); assert.throws(() => check(s))
  }
  assert.throws(() => checkPrefix05(id, windows, events(), 1, 12000))
})

test('05: require unique writable textB on this observed B instance with the exact prior value', () => {
  const tree = '- [1/2] Edit valueWritable=true "textB" = "" automationId="textB" patterns=["Value"]'
  const state = { appHandle: 'app', windowId: '202', windows: [{ ...windows.B, isOnScreen: true }], tree, snapshotId: 'snap', truncated: false, hasUnreadableElements: false }
  assert.equal(textTarget05(state, windows.B, ''), '1/2')
  for (const delta of [{ tree: tree + '\n' + tree }, { tree: tree.replace('true', 'false') }, { windowId: '101' }, { truncated: true }, { windows: [] }]) {
    assert.throws(() => textTarget05({ ...state, ...delta }, windows.B, ''))
  }
  assert.throws(() => textTarget05(state, windows.B, 'other'))
})
