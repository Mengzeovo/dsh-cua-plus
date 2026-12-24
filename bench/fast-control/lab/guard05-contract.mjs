import { createHash } from 'node:crypto'
import { readNodeValue } from '../../../fast-control/guard/policy.mjs'
import assert from 'node:assert/strict'

export function guard05Command(id) {
  assert.match(id, /^rc4-[0-9a-f]{8}-[0-9a-f]{4}$/)
  return {
    description: 'Guard05: verify B, then two guarded textB writes ' + id,
    code: [
      'await (async () => {',
      'const b = globalThis.lab05B;',
      "await tools.cua({method:'getState',params:{appHandle:b.app.appHandle,windowId:b.win.windowId,showDiff:false}});",
      `inspect("guard05-observed:${id}");`,
      '})();',
    ].join('\n'),
  }
}

export const values05 = id => [1, 2].map(i => `g05-${id}-${i}`)
export const stages05 = ['arm', 'request-bound', 'write-check', 'self-dispatch', 'request-bound', 'write-check', 'self-dispatch', 'disarm']

export function textTarget05(state, b, expectedValue) {
  assert.equal(state.windowId, b.windowId)
  assert.ok(state.appHandle && state.snapshotId && state.truncated === false && state.hasUnreadableElements === false)
  const listed = state.windows.filter(w => w.windowId === b.windowId)
  assert.ok(listed.length === 1 && listed[0].title === b.title && listed[0].isOnScreen === true)
  const hits = state.tree.split(/\r?\n/).filter(line => line.includes(' automationId="textB"'))
  assert.equal(hits.length, 1)
  const elementId = /^\s*- \[([0-9/]+)\] Edit /.exec(hits[0])?.[1]
  assert.ok(elementId)
  assert.deepEqual(readNodeValue(state.tree, elementId), { ok: true, writable: true, value: expectedValue })
  return elementId
}

// Raw streams keep their own sequence numbers. A timer sample is not continuous monitoring.
export function checkPrefix05(id, windows, streams, count, now) {
  const { A, B } = windows
  assert.ok(A.pid !== B.pid && A.hwnd !== B.hwnd)
  const expected = values05(id).slice(0, count)
  const writes = []
  for (const role of ['A', 'B']) {
    const w = windows[role], events = streams[role]
    assert.equal(w.title, 'D5' + role + ' ' + id)
    assert.ok([w.pid, w.hwnd].every(n => Number.isSafeInteger(n) && n > 0) && w.windowId === String(w.hwnd))
    const ready = events.filter(e => e.field === 'ready' && e.via === 'Shown')
    assert.ok(ready.length === 1 && ready[0].hwnd === w.hwnd)
    if (role === 'B') assert.ok(Number.isSafeInteger(ready[0].controlHwnd) && ready[0].controlHwnd > 0)
    const samples = events.filter(e => e.field === 'pulse' && e.via === 'Sample')
    assert.ok(samples.length && Number.isSafeInteger(samples.at(-1).wall))
    if (now !== undefined) assert.ok(now >= samples.at(-1).wall && now - samples.at(-1).wall < 1500, 'fixture monitor stale')
    for (const [i, e] of events.entries()) {
      assert.ok(e.pid === w.pid && e.role === role && e.title === w.title && e.windowHwnd === w.hwnd)
      assert.ok(e.seq === i + 1 && Number.isSafeInteger(e.tick) && (!i || e.tick >= events[i - 1].tick))
      if (e.seq >= ready[0].seq) assert.equal(e.controlHwnd, ready[0].controlHwnd, 'fixture control rebuilt')
      if (e.seq >= ready[0].seq) assert.equal(e.foregroundHwnd, A.hwnd, 'A not in foreground')
      if (e.via === 'TextChanged') {
        assert.ok(role === 'B' && e.field === 'textB' && e.seq > ready[0].seq && e.hwnd > 0 && e.hwnd === ready[0].controlHwnd)
        writes.push(e)
      } else {
        assert.ok(['ready/Shown', 'pulse/Sample', 'focus/GotFocus', 'focus/LostFocus'].includes(e.field + '/' + e.via), 'unexpected fixture event: ' + e.via)
      }
    }
  }
  assert.deepEqual(writes.map(e => [e.valueHash, e.valueLen]), expected.map(value => [createHash('sha256').update(value).digest('hex').slice(0, 16), value.length]))
  return writes
}
