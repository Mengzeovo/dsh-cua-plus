import assert from 'node:assert/strict'
import test from 'node:test'
import { runHost } from './fixture.mjs'

const single = { enabled: true, taskId: 'single', appHandle: 'app-X', windowId: '123',
  field: '编号', value: 'R031-01', confirm: '确认', receipt: 'OK-R031', timeoutMs: 2000 }

const semantic = { ...single, taskId: 'semantic', fieldChoices: ['文号', '名称'],
  confirmChoices: ['Verify', 'Confirm'], route: 'kimi-coding/k3.2-flash' }

for (const mode of ['ptc', 'dedicated']) {
  test(`${mode}: the registered single form call has one independently received write and confirmation`, t => {
    if (!process.env.DSH_INSTALL_DIR || !(process.env.DSH_NODE_EXECUTABLE || process.env.DSH_ELECTRON_EXECUTABLE)) {
      return t.skip('DSH installation anchors unavailable')
    }
    const [sample] = runHost(mode, [{ args: single }])
    assert.equal(sample.result.outcome, 'verified')
    assert.equal(sample.outerCalls, 1)
    assert.deepEqual(sample.received.writes, [{ field: '编号', value: 'R031-01' }])
    assert.deepEqual(sample.received.confirmations, ['确认'])
    assert.equal(sample.received.initialReceipt, null)
    assert.equal(sample.received.receipt, 'OK-R031')
    assert.deepEqual(sample.calls.map(c => c.method), ['getState', 'getState', 'setValue', 'getState', 'invoke', 'getState'])
    assert.equal(sample.modelRequests, 0)
  })

  test(`${mode}: two Kimi Low choices reuse one offline session and reach the selected controls`, t => {
    if (!process.env.DSH_INSTALL_DIR || !(process.env.DSH_NODE_EXECUTABLE || process.env.DSH_ELECTRON_EXECUTABLE)) {
      return t.skip('DSH installation anchors unavailable')
    }
    const [sample] = runHost(mode, [{ args: semantic }])
    assert.equal(sample.result.outcome, 'verified', sample.result.reason)
    assert.deepEqual(sample.received.fields, { '文号': 'R031-01', '名称': '' })
    assert.deepEqual(sample.received.confirmations, ['Confirm'])
    assert.equal(sample.modelSessions, 1)
    assert.equal(sample.modelRequests, 2)
    assert.equal(sample.result.modelCalls, 2)
    assert.deepEqual(sample.judgments.map(j => j.priorDecisions), [0, 1])
    assert.ok(sample.judgments.every(j => j.inputBytes > 0 && j.outputBytes > 0))
  })

  test(`${mode}: a caller cancellation after field readback prevents confirmation`, t => {
    if (!process.env.DSH_INSTALL_DIR || !(process.env.DSH_NODE_EXECUTABLE || process.env.DSH_ELECTRON_EXECUTABLE)) {
      return t.skip('DSH installation anchors unavailable')
    }
    const [sample] = runHost(mode, [{ args: single, scenario: 'cancel' }])
    assert.equal(sample.received.writes.length, 1)
    assert.deepEqual(sample.received.confirmations, [])
    assert.equal(sample.bridge.cancel, 1)
    assert.equal(sample.result, null)
    assert.equal(sample.errorCode, 'ABORTED')
  })

  test(`${mode}: one registered call fills all three fields, returns progress and never replays a denied write`, t => {
    if (!process.env.DSH_INSTALL_DIR || !(process.env.DSH_NODE_EXECUTABLE || process.env.DSH_ELECTRON_EXECUTABLE)) {
      return t.skip('DSH installation anchors unavailable')
    }
    const args = { ...single, extraFields: [{ field: '备注', value: 'N031-02' }, { field: '标题', value: 'T031-03' }] }
    const [ok, denied] = runHost(mode, [{ args }, { args: { ...args, taskId: 'denied' }, scenario: 'third-denied' }])
    assert.equal(ok.outerCalls, 1)
    assert.deepEqual(ok.received.atConfirmation, [{ '编号': 'R031-01', '备注': 'N031-02', '标题': 'T031-03' }])
    assert.deepEqual(ok.received.confirmations, ['确认'])
    assert.equal(ok.received.receipt, 'OK-R031')
    assert.equal(ok.result.outcome, 'verified')
    assert.deepEqual([ok.result.writes, ok.result.verifiedSteps, ok.result.observations], [4, 4, 6])
    assert.equal(ok.calls.length, 10)
    assert.deepEqual(ok.result.decisions, [])
    assert.equal(denied.outerCalls, 1)
    assert.equal(denied.result.reason, 'DISPATCH_DENIED')
    assert.equal(denied.result.verifiedSteps, 2)
    assert.equal(denied.attempted.filter(c => c.method === 'setValue').length, 3)
    assert.equal(denied.received.writes.length, 2)
    assert.deepEqual(denied.received.confirmations, [])
  })
}
