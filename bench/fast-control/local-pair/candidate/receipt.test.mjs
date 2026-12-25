import assert from 'node:assert/strict'
import test from 'node:test'
import { stopCause, assessCandidate, assessLocalConfirmation } from '../receipt.mjs'

function sample() {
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
  return { image, rows, audit }
}

test('self-test requires a matching build and both UIA reads bracketing one receipt while A stays in front', () => {
  const { image, rows, audit } = sample()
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

test('visible local pair requires independently recorded confirmation after read-back, never a mere invoke reply', () => {
  const { image, rows, audit } = sample()
  rows.splice(4, 0, { ...rows[3], event: 'confirmed', ms: 3420, samples: 30 })
  rows[5].ms = 5020
  rows.forEach((r, i) => { r.confirmations = Number(i >= 4) })
  audit.forEach(a => { a.confirmations = 0 })
  for (const [step, ms, confirmations] of [['invoke-enter', 3400, 0], ['invoke-returned', 3410, 0], ['click-verified', 3460, 1]]) {
    audit.push({ ...audit[5], step, ms, samples: 30, confirmations, phase: confirmations ? 'confirmed' : 'received' })
  }
  assert.equal(assessLocalConfirmation(rows, audit, image), 'local-confirmation-observed')
  // Regression: the button event can still arrive after A.Deactivate has stopped the run.
  const stop = { ...rows[4], event: 'stopped', cause: 'a-deactivated', lost: true, confirmations: 0 }
  const close = { ...rows[6], lost: true, bActivations: 1, bActivationMs: stop.ms + 6, bForeground: true }
  const interrupted = [...rows.slice(0, 4), stop, close]
  assert.equal(assessLocalConfirmation(interrupted, audit.slice(0, 7), image), 'unverified')
  assert.equal(stopCause(interrupted), 'a-deactivated')
  for (const corrupt of [
    r => r.splice(4, 1), r => r[4].confirmations++, r => r[4].bActivations++, r => r[4].lost = true,
    r => r[4].touched = true, r => r[4].ms = 3390, (r, a) => a[6].foregroundA = false, (r, a) => a[7].autoFocus = true,
    (r, a) => a[8].confirmations = 0, (r, a) => a.splice(5, 1), (r, a) => a.push(a[8]),
  ]) {
    const [r, a] = structuredClone([rows, audit]); corrupt(r, a)
    assert.equal(assessLocalConfirmation(r, a, image), 'unverified')
  }
})
