import assert from 'node:assert/strict'
import test from 'node:test'
import { assess, canObserveB, stopCause } from './receipt.mjs'

const ok = [ ['shown', 0, 0], ['armed', 300, 0], ['ready', 900, 0], ['received', 1400, 1], ['observed', 2800, 1], ['closed', 9000, 1] ]
const receipt = (entries = ok) => entries.map(([event, ms, writes]) => ({ event, ms, writes, samples: Math.max(0, Math.floor((ms - 300) / 40)),
  cause: '', firstBQueryMs: null,
  bActivations: 0, bActivationMs: null, bMouseMs: null, bForeground: null, lost: false, touched: false, exact: writes === 1 }))
const observed = { dispatched: true, foregroundChanged: false, readBack: true }

test('local only: user starts A, one matching B receipt and read-back; never a batch verdict', () => {
  assert.equal(assess(receipt(), observed), 'single-write-observed')
})

test('local only: refuse stale, incomplete, duplicate, off-target or interrupted observations', () => {
  for (const change of [
    rows => rows.splice(3, 1), rows => rows.push(rows.at(-1)), rows => rows[3].writes++,
    rows => rows[4].lost = true, rows => rows[2].touched = true, rows => rows[3].exact = false,
    rows => rows[3].samples = 0, rows => rows[2].ms = 450, rows => rows[4].ms = 1450,
    rows => rows[3].ms = 500, rows => rows[3].event = 'blocked', rows => rows[2].writes++,
  ]) {
    const rows = receipt(); change(rows)
    assert.equal(assess(rows, observed), 'unverified')
  }
  for (const change of [{ dispatched: false }, { foregroundChanged: null }, { foregroundChanged: true }, { readBack: false }]) {
    assert.equal(assess(receipt(), { ...observed, ...change }), 'unverified')
  }
})

test('activation alone is not mouse input, but still disqualifies the trial', () => {
  for (const index of [0, 1, 2, 3, 4, 5]) {
    const rows = receipt()
    for (const r of rows.slice(index)) Object.assign(r, { bActivations: 1, bActivationMs: rows[index].ms, bForeground: false })
    assert.equal(assess(rows, observed), 'unverified')
  }
})

test('observe B only after a clean, stable A start, never on stale or ambiguous data', () => {
  const ready = () => receipt().slice(0, 3)
  assert.equal(canObserveB(ready()), true)
  for (const rows of [[], ready().slice(0, 1), ready().slice(0, 2), receipt(), [...ready(), {event:'stopped'}]]) {
    assert.equal(canObserveB(rows), false)
  }
  for (const change of [
    r => r[2].bActivations++, r => r[2].bMouseMs = 800, r => r[1].bForeground = true,
    r => r[2].bActivationMs = 800, r => delete r[2].bActivations, r => r[0].cause = 'b-activated',
    r => r[1].lost = true, r => r[2].writes++, r => r[2].ms = r[1].ms + 549,
    r => r[2].samples = 3, r => r[2].firstBQueryMs = 950, r => r[2].touched = true,
  ]) {
    const rows = receipt(); change(rows)
    assert.equal(canObserveB(rows.slice(0, 3)), false)
    assert.equal(assess(rows, observed), 'unverified')
  }
})

test('an object query is diagnostic only; its first timestamp cannot change', () => {
  const rows = receipt()
  for (const row of rows.slice(1)) row.firstBQueryMs = 211
  assert.equal(stopCause(rows), null)
  assert.equal(canObserveB(rows.slice(0, 3)), true)
  assert.equal(assess(rows, observed), 'single-write-observed')
  rows[2].firstBQueryMs = 860
  assert.equal(canObserveB(rows.slice(0, 3)), false)
  assert.equal(assess(rows, observed), 'unverified')
})

test('a legacy stop is ambiguous; later signals cannot rewrite a recorded stop', () => {
  const shown = { event: 'shown', ms: 96, writes: 0, samples: 0, lost: false, touched: false, exact: false }
  const stopped = { ...shown, event: 'stopped', ms: 1421, touched: true }
  const closed = { ...stopped, event: 'closed', ms: 9452 }
  for (const trace of [[shown, stopped], [shown, stopped, closed]]) {
    assert.equal(assess(trace, observed), 'unverified')
    assert.equal(canObserveB(trace), false)
    assert.equal(stopCause(trace), 'unknown')
  }
  const activation = { ...stopped, cause: 'b-activated', touched: false, bActivationMs: 1421, bMouseMs: null }
  assert.equal(stopCause([shown, activation, { ...closed, bMouseMs: 1422 }]), 'b-activated')
  assert.equal(stopCause([shown, { ...stopped, cause: 'b-mouse-down', bMouseMs: 1421 }]), 'b-mouse-down')
  assert.equal(stopCause(receipt()), null)
})
