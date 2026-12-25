import assert from 'node:assert/strict'
import test from 'node:test'
import { assessCandidate } from '../receipt.mjs'

test('self-test requires a matching build and both UIA reads bracketing one receipt while A stays in front', () => {
  const image = 'A'.repeat(64)
  const rows = ['shown', 'armed', 'ready', 'received', 'observed', 'closed'].map((event, i) => ({
    event, ms: [100, 2000, 2580, 3200, 4540, 12540][i], samples: [0, 0, 12, 25, 55, 55][i],
    cause: '', writes: Number(i >= 3), exact: i >= 3, lost: false, touched: false, bActivations: 0,
    bMouseMs: null, bActivationMs: null, bForeground: null, firstBQueryMs: i < 3 ? null : 2600,
  }))
  const audit = ['read-start', 'empty-edit-verified', 'write-check', 'set-value-enter', 'returned', 'read-back-verified'].map((step, i) => ({
    step, image, ms: [2590, 2750, 3170, 3180, 3210, 3370][i], samples: [12, 15, 24, 24, 25, 29][i],
    writes: Number(i >= 4), phase: i < 4 ? 'ready' : 'received', foregroundA: true, activations: 0, mouse: false,
    autoFocusBefore: true, autoFocus: false,
  }))
  assert.equal(assessCandidate(rows, audit, image), 'candidate-self-test-observed')
  for (const corrupt of [
    (r, a) => a.pop(), (r, a) => a[0].image = 'B'.repeat(64), (r, a) => a[1].foregroundA = false,
    (r, a) => a[2].samples = 16, (r, a) => a[2].ms = 318, (r, a) => a[4].writes = 2,
    (r, a) => a[5].mouse = true, r => r[3].lost = true, r => r[4].bActivations++, r => r[5].event = 'stopped',
    (r, a) => a[0].autoFocus = true, (r, a) => delete a[3].autoFocus, (r, a) => a[3].autoFocus = true,
    (r, a) => a[3].ms = r[3].ms + 1, (r, a) => a.splice(3, 1), (r, a) => a[5].autoFocusBefore = null,
  ]) {
    const [r, a] = structuredClone([rows, audit]); corrupt(r, a)
    assert.equal(assessCandidate(r, a, image), 'unverified')
  }
})
