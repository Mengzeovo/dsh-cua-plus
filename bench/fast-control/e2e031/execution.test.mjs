import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { runHost, skipHost } from '../forms-host/fixture.mjs'
import { trials } from '../accept031/receipt.mjs'
import { analyzeBatch } from './report.mjs'

for (const mode of ['ptc', 'dedicated']) {
  test(`${mode}: optional offline recorder brackets only actual dispatch and independent F+0 delivery`, { skip: skipHost }, () => {
    const batchId = randomUUID().slice(0, 8)
    const cases = trials(batchId).filter(t => !t.branches && !['duplicate-field', 'unauthorized-label'].includes(t.request.scenario))
    const requests = cases.map(({ request }) => {
      // The existing fixture prefixes the mark; the trace contract uses the mark as taskId.
      const taskId = request.args.taskId.slice('trial-031-'.length)
      return { ...request, args: { ...request.args, taskId } }
    })
    const samples = runHost(mode, requests, { trace: { batchId, version: 'rc4-forms' } })
    const runs = samples.map(({ received, events }, i) => ({ taskId: requests[i].args.taskId, mode: 'execution', events, received }))
    const results = analyzeBatch({ batchId, version: 'rc4-forms', runs }, 'rc4-forms').runs
    for (const [i, sample] of samples.entries()) {
      const result = results[i]
      assert.equal(result.verified, cases[i].expected.outcome === 'verified', requests[i].scenario)
      assert.equal(result.complete, false)
      assert.equal(result.answerMs, null)
      assert.equal(result.receiptMs, null)
      assert.equal(result.counts.main, 0)
      assert.equal(result.counts.aux, 0)
      const handoff = cases[i].expected.outcome === 'handoff'
      assert.equal(result.counts.handoffs, Number(handoff), requests[i].scenario)
      assert.equal(result.durations.executionMs, sample.wallMs)
      const { events } = sample
      assert.equal(events[0].kind, 'tool.start')
      assert.equal(events.at(-1).kind, 'tool.end')
      assert.equal(events.at(-1).at, sample.wallMs)
      assert.ok(events.every(e => e.batchId === batchId && e.taskId === requests[i].args.taskId))
      assert.equal(events.filter(e => e.kind === 'write').length, sample.received.writes.length)
      assert.doesNotMatch(JSON.stringify(events), /PRIVATE_TREE/)
    }
  })
}

test('an execution trace records the window that received the request, not the expected default', { skip: skipHost }, () => {
  const { args } = trials('other')[0].request
  const request = { args: { ...args, taskId: 'other0', appHandle: 'app-Y', windowId: '456' } }
  const trace = { batchId: 'other-window', version: 'rc4-forms' }
  const [{ events, received }] = runHost('dedicated', [request], { trace })
  const runs = [{ taskId: 'other0', mode: 'execution', events, received }]
  assert.equal(analyzeBatch({ ...trace, runs }, trace.version).runs[0].reason, 'WRONG_TARGET')
})

test('outer dispatch offsets bracket every receiver call without assigning host startup to the model', { skip: skipHost }, () => {
  const [sample] = runHost('dedicated', [trials('clock')[3].request], { deliveryTiming: true })
  assert.equal(sample.deliveryOffsetsMs.length, sample.calls.length)
  let previous = 0
  for (const value of sample.deliveryOffsetsMs) {
    assert.ok(value >= previous && value <= sample.wallMs)
    previous = value
  }
})
