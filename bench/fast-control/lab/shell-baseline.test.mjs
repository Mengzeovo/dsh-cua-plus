import test from 'node:test'
import assert from 'node:assert/strict'
import { shellSample } from './test-support/focus-sample.mjs'
import { checkFocusPrefix } from './focus-verdict.mjs'

test('passive shell witness is distinct from prepared A and cannot accept a normal window or a handoff', () => {
  const id = 'rc4-12345678-9000'
  const { request, streams } = shellSample({ id })
  const check = (s, passive) => checkFocusPrefix(id, request.windows, s, 2, undefined, request.baseline, false, true, passive)
  assert.throws(() => check(streams, false))
  assert.equal(check(streams, true).received.length, 2)
  for (const damage of [
    s => delete s.A[0].startup, s => s.A[0].startup.beforeCreatePid++, s => s.A[0].startup.shellDesktop = false,
    s => s.A[0].startup.showWithoutActivation = false, s => s.A[2].foregroundPid++, s => s.A[2].shellHwnd++,
    s => s.A[3].via = 'Activated', s => s.A.at(-1).foregroundHwnd++, s => s.B[4].shellHwnd++,
    s => s.A[2].via = 'MouseDown', s => s.B[2].foregroundPid++, s => s.B[1].foregroundHwnd++,
    s => s.B.at(-1).buttonTrace.pointerSame = false, s => s.B[4].buttonTrace.inMessage = false,
  ]) {
    const copy = structuredClone(streams)
    damage(copy)
    assert.throws(() => check(copy, true), String(damage))
  }
})
