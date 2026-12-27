import assert from 'node:assert/strict'
import test from 'node:test'
import { skipHost } from '../forms-host/fixture.mjs'
import { capture, plan } from './run.mjs'

test('counterbalance by round, not by changing registration or case order between A and B', () => {
  for (const ab of [false, true]) {
    const jobs = plan(2, ab)
    assert.equal(jobs.length, 16)
    assert.deepEqual(jobs.slice(0, 2).map(job => job.arm), ['ptc', ab ? 'retained' : 'dedicated'])
    assert.deepEqual(jobs.slice(8, 10).map(job => job.arm), [ab ? 'retained' : 'dedicated', 'ptc'])
    assert.equal(jobs[0].group, 'empty')
    assert.equal(jobs[8].group, 'small')
  }
})

test('dedicated small control runs cold / warm-up / warm, with neither model nor action', { skip: skipHost }, () => {
  const result = capture({ arm: 'dedicated', group: 'small', round: 1 }, 'clock001')
  assert.equal(result.error, null)
  assert.deepEqual(result.rows.map(r => r.phase), ['cold', 'warmup', 'warm'])
  for (const row of result.rows) {
    assert.ok(row.ok)
    assert.equal(row.receipt, null)
    assert.equal(row.ms.lastReceiver, null)
    assert.equal(row.sample.modelRequests, 0)
    assert.equal(row.sample.calls.length, 0)
  }
  assert.ok(result.withReleaseMs >= result.release.wallMs)
})

test('dedicated form pairs child program results before completing the outer call', { skip: skipHost }, () => {
  const result = capture({ arm: 'dedicated', group: 'clear', round: 1 }, 'inner001')
  assert.equal(result.error, null)
  for (const row of result.rows) {
    assert.ok(row.ok, row.reason)
    assert.equal(row.receipt.verified, true)
    assert.equal(row.ms.toProgramFinish, null)
    assert.equal(row.ms.afterLedger, null)
    assert.ok(row.ms.internalLedger >= 0)
    assert.equal(row.sample.clock.marks.filter(m => m.kind === 'program.finish').length, 10)
  }
})
