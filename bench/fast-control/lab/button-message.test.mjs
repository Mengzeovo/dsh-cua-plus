import assert from 'node:assert/strict'
import test from 'node:test'
import { checkFocusPrefix } from './focus-verdict.mjs'
import { buttonSample, preparedSample } from './test-support/focus-sample.mjs'

const args = { id: 'rc4-00000000-0001', archive: 'b'.repeat(64), backendRevision: 'c'.repeat(40) }
function check({ request, streams }, count = 2) {
  return checkFocusPrefix(args.id, request.windows, streams, count, undefined, request.baseline, true, true)
}

test('message trial: a normal Click receipt is insufficient even if A stays in front', () => {
  assert.throws(() => check(preparedSample(args)))
  const sample = buttonSample(args)
  assert.equal(check(sample).received.length, 2)
  for (const mutate of [
    b => b[0].buttonTrace.messages++, b => b[2].buttonTrace.focus = true,
    b => b[3].buttonTrace.down = true, b => b[4].buttonTrace.up = true,
    b => b[4].buttonTrace.inMessage = false, b => b[4].buttonTrace.sent = false,
    b => b[4].buttonTrace.messages++, b => b[4].buttonTrace.enteredAt = b[4].wall + 1,
    b => b[4].buttonTrace.pointerSame = true, b => b[5].buttonTrace.pointerSame = false,
    b => b[5].buttonTrace.enteredAt++, b => b[5].buttonTrace.messages++,
    b => b[5].buttonTrace.inMessage = true, b => delete b[5].buttonTrace,
    b => b[5].buttonTrace.focus = true, b => b[4].foregroundPid++,
  ]) {
    const copy = structuredClone(sample)
    mutate(copy.streams.B)
    assert.throws(() => check(copy), String(mutate))
  }
})
