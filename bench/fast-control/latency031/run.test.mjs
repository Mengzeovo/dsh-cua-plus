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
  assert.deepEqual(result.rows.map(r => r.phase), ['cold', 'warmup', 'warm'])
  const programs = [
    ['getState'], ['getState'],
    ['setValue', 'getState'], ['setValue', 'getState'], ['setValue', 'getState'],
    ['invoke'], ['getState'],
  ]
  const boundaries = programs.flatMap(methods => [
    ...methods.flatMap(() => ['receiver.start', 'receiver.end']),
    'program.finish', 'program.result',
  ])
  const expected = ['form.start', ...boundaries, 'form.result']
  for (const row of result.rows) {
    assert.ok(row.ok, row.reason)
    assert.equal(row.receipt.verified, true)
    assert.equal(row.ms.toProgramFinish, null)
    assert.equal(row.ms.afterLedger, null)
    assert.ok(Number.isFinite(row.ms.internalLedger) && row.ms.internalLedger >= 0)
    assert.deepEqual(row.sample.calls.map(c => c.method), programs.flat(), row.phase)
    const kinds = row.sample.clock.marks.map(m => m.kind)
    assert.deepEqual(kinds.filter(kind => expected.includes(kind)), expected, row.phase)
  }
})
