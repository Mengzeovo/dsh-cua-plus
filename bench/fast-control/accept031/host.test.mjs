import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { runHost } from '../forms-host/fixture.mjs'
import { trials, checkReceipt } from './receipt.mjs'

function checkDelivery(task, sample) {
  checkReceipt(task, sample.received)
  const { expected, values, request } = task
  const delivered = sample.calls.map(c => c.method)
  const edits = Array(expected.edits).fill('setValue')
  assert.equal(delivered[0], 'getState')
  assert.deepEqual(delivered.filter(m => m !== 'getState'), expected.confirm ? [...edits, 'invoke'] : edits)
  for (const [i, method] of delivered.entries()) {
    if (method !== 'getState') assert.equal(delivered[i + 1], 'getState', `missing readback after ${method}`)
  }
  if (request.scenario === 'delayed') assert.ok(delivered.length - delivered.indexOf('invoke') >= 3)
  assert.deepEqual(sample.attempted.map(c => c.method),
    expected.denied ? [...delivered, 'setValue'] : delivered)
  assert.deepEqual(sample.attempted.filter(c => c.method === 'setValue').map(c => c.params.value),
    values.slice(0, expected.edits + (expected.denied ?? 0)))
}

function checkOutcome({ expected, request, branches }, sample) {
  const { result, bridge } = sample
  assert.equal(sample.outerCalls, 1)
  assert.equal(sample.modelRequests, branches)
  assert.equal(sample.modelSessions, branches ? 1 : 0)
  assert.deepEqual(sample.judgments.map(j => j.priorDecisions), [0, 1].slice(0, branches))
  assert.equal(bridge.arm, expected.edits ? 1 : 0)
  assert.equal(bridge.disarm, bridge.arm)
  if (expected.errorCode) {
    // rc.4 replaces the cancelled tool value; there is no observable progress report.
    assert.equal(result, null)
    assert.equal(sample.errorCode, expected.errorCode)
    assert.equal(sample.isError, true)
    assert.equal(bridge.cancel, 1)
    return
  }
  assert.equal(sample.isError, false)
  assert.equal(result.outcome, expected.outcome)
  assert.equal(result.verifiedSteps, expected.steps)
  assert.equal(result.modelCalls, branches)
  assert.deepEqual(result.decisions.map(d => d.requests), Array(branches).fill(1))
  if (branches) assert.equal(result.route, request.args.route)
  // Writes count dispatch attempts, not deliveries: a denied third edit still counts.
  assert.equal(result.writes, sample.attempted.filter(c => c.method !== 'getState').length)
  assert.equal(result.observations, sample.calls.filter(c => c.method === 'getState').length)
  assert.equal(result.confirmation, expected.confirm ? expected.outcome : 'not-started')
  if (expected.outcome === 'verified') assert.equal(result.reason, 'OK')
  if (request.scenario === 'third-denied') assert.equal(result.reason, 'DISPATCH_DENIED')
  if (request.scenario === 'duplicate-field') assert.equal(result.reason, 'AMBIGUOUS_CONTROL')
  if (request.scenario === 'unauthorized-label') assert.equal(result.reason, 'UNSAFE_VIEW')
  if (request.scenario === 'missing-receipt') assert.match(result.reason, /^(TIMEOUT|OBSERVATION_LIMIT)$/)
}

// Wall time covers only the outer dispatch, not setup, end-to-end model time or isolated waits.
function metrics(label, sample) {
  const { result, calls, received, judgments } = sample
  const invoke = calls.findIndex(c => c.method === 'invoke')
  return {
    label, outcome: result?.outcome ?? sample.errorCode, reason: result?.reason ?? null,
    verifiedSteps: result?.verifiedSteps ?? null, edits: received.writes.length, confirmations: received.confirmations.length,
    outerCalls: sample.outerCalls, attempted: sample.attempted.length, delivered: calls.length,
    observations: calls.filter(c => c.method === 'getState').length,
    receiptReads: invoke < 0 ? null : calls.slice(invoke + 1).filter(c => c.method === 'getState').length,
    modelRequests: sample.modelRequests, modelSessions: sample.modelSessions,
    payloadBytes: judgments.map(j => j.payloadBytes),
    inputBytes: sample.inputBytes, outputBytes: sample.outputBytes,
    wallMs: Number(sample.wallMs.toFixed(2)), waitMs: null,
  }
}

for (const mode of ['ptc', 'dedicated']) {
  test(`${mode}: registered cua_fast_form, synthetic window and offline Kimi Low`, async t => {
    if (!process.env.DSH_INSTALL_DIR || !(process.env.DSH_NODE_EXECUTABLE || process.env.DSH_ELECTRON_EXECUTABLE)) {
      return t.skip('DSH installation anchors unavailable')
    }
    const tasks = trials(`${mode[0]}${randomUUID().slice(0, 8)}-`)
    const samples = runHost(mode, tasks.map(task => task.request), { compactContext: true })
    for (const [i, task] of tasks.entries()) {
      const label = `${mode}: ${task.request.scenario} F+${task.branches}`
      await t.test(label, sub => {
        const sample = samples[i]
        if (process.env.ACCEPT031_REPORT === '1') sub.diagnostic(`SYNTH ${JSON.stringify(metrics(label, sample))}`)
        checkDelivery(task, sample)
        checkOutcome(task, sample)
        if (task.request.scenario === 'third-denied') {
          // A second rejection leaves exactly the same window receipt. The host trace must catch it.
          const retry = [...sample.attempted, sample.attempted.at(-1)]
          assert.throws(() => checkDelivery(task, { ...sample, attempted: retry }))
          const overstated = { ...sample.result, verifiedSteps: 3 }
          assert.throws(() => checkOutcome(task, { ...sample, result: overstated }))
        }
        if (task.branches === 2) {
          assert.throws(() => checkOutcome(task, { ...sample, modelRequests: 3 }))
          assert.throws(() => checkOutcome(task, { ...sample, modelSessions: 2 }))
        }
      })
    }
  })
}
