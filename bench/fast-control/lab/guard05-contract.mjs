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

const positive = n => Number.isSafeInteger(n) && n > 0
const staleMs = 1500
export const setupLimit05 = 5000

// Shown identifies the fixture, not the desktop foreground. Never trim the startup rows.
function checkStream(id, role, w, events, now) {
  assert.equal(w.title, 'D5' + role + ' ' + id)
  assert.ok(positive(w.pid) && positive(w.hwnd) && w.windowId === String(w.hwnd))
  const shown = events.filter(e => e.field === 'ready' && e.via === 'Shown')
  assert.ok(shown.length === 1 && shown[0].hwnd === w.hwnd, 'missing or repeated Shown')
  const ready = shown[0]
  let lastPulse
  for (const [i, e] of events.entries()) {
    assert.ok(e.pid === w.pid && e.role === role && e.title === w.title && e.windowHwnd === w.hwnd, 'fixture identity changed')
    assert.ok(e.seq === i + 1 && positive(e.tick) && positive(e.wall) && (!i || e.tick >= events[i - 1].tick), 'invalid fixture sequence')
    assert.ok(positive(e.foregroundHwnd) && positive(e.foregroundPid), 'unknown foreground owner')
    if (e.seq >= ready.seq) assert.equal(e.controlHwnd, ready.controlHwnd, 'fixture control rebuilt')
    if (e.seq > ready.seq) assert.ok(e.tick - (lastPulse ?? ready).tick < staleMs, 'fixture monitor gap')
    if (e.field === 'pulse' && e.via === 'Sample') {
      assert.ok(e.seq > ready.seq && e.hwnd === w.hwnd && (!lastPulse || e.tick > lastPulse.tick))
      lastPulse = e
    }
  }
  if (now !== undefined) {
    const age = now - (lastPulse ?? ready).wall
    assert.ok(age >= 0 && age < staleMs, 'fixture monitor stale')
  }
  return { ready, lastPulse }
}

const passive = e => ['ready/Shown', 'pulse/Sample', 'focus/GotFocus', 'focus/LostFocus'].includes(e.field + '/' + e.via)

// Only one natural handoff to A is allowed. Once seen, even a brief loss is terminal.
// The same earliest baseline is derived by the guest, both write checks and replay.
export function baseline05(id, A, events, now) {
  const { ready } = checkStream(id, 'A', A, events, now)
  let firstSeq, firstPulse, baseline, initial, pulses = 0
  let handoffPending = ready.foregroundHwnd !== A.hwnd
  for (const e of events) {
    if (!baseline) assert.ok(e.tick - ready.tick < setupLimit05, 'A startup timed out')
    if (e.foregroundHwnd !== A.hwnd) {
      assert.ok(!firstSeq, 'A lost foreground')
      initial ??= e
      assert.ok(e.foregroundPid !== A.pid && e.foregroundHwnd === initial.foregroundHwnd &&
        e.foregroundPid === initial.foregroundPid, 'unexpected foreground before A acquisition')
    } else {
      assert.equal(e.foregroundPid, A.pid, 'A foreground PID mismatch')
      firstSeq ??= e.seq
    }
    if (e.field === 'foreground' && e.via === 'Foreground') {
      assert.ok(handoffPending && e.seq > ready.seq && e.fromHwnd === ready.foregroundHwnd &&
        e.toHwnd === A.hwnd && e.hwnd === A.hwnd && e.foregroundHwnd === A.hwnd, 'unexpected foreground transition')
      handoffPending = false
    } else {
      assert.ok(passive(e), 'unexpected A event: ' + e.via)
    }
    if (e.via === 'Sample' && firstSeq) {
      assert.ok(!handoffPending, 'missing foreground transition to A')
      firstPulse ??= e
      if (++pulses >= 3 && e.tick - firstPulse.tick >= 400) baseline ??= { firstSeq, stableSeq: e.seq, tick: e.tick }
    }
  }
  return baseline ?? null
}

export function checkPrefix05(id, windows, streams, count, now, baseline) {
  const { A, B } = windows
  assert.ok(A.pid !== B.pid && A.hwnd !== B.hwnd)
  const observed = baseline05(id, A, streams.A, now)
  assert.ok(observed, 'A foreground not ready')
  assert.deepEqual(baseline, observed, 'A baseline mismatch')
  const { ready, lastPulse } = checkStream(id, 'B', B, streams.B, now)
  assert.ok(lastPulse && positive(ready.controlHwnd))
  // Both windows use the same guest GetTickCount64. Equal ticks don't establish order.
  assert.ok(streams.B[0].tick > observed.tick, 'B opened before stable A')
  const expected = values05(id).slice(0, count)
  const writes = []
  for (const e of streams.B) {
    assert.ok(e.foregroundHwnd === A.hwnd && e.foregroundPid === A.pid, 'A not in foreground')
    if (e.via === 'TextChanged') {
      assert.ok(e.field === 'textB' && e.seq > ready.seq && e.hwnd === ready.controlHwnd)
      writes.push(e)
    } else {
      assert.ok(passive(e), 'unexpected B event: ' + e.via)
    }
  }
  assert.deepEqual(writes.map(e => [e.valueHash, e.valueLen]), expected.map(value => [createHash('sha256').update(value).digest('hex').slice(0, 16), value.length]))
  return writes
}
