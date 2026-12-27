import assert from 'node:assert/strict'
import test from 'node:test'
import { trials, checkReceipt } from '../accept031/receipt.mjs'
import { runHost, skipHost } from '../forms-host/fixture.mjs'

for (const mode of ['ptc', 'dedicated']) {
  test(`${mode}: a delayed value is read again without a second setValue or a new plan`, { skip: skipHost }, () => {
    const [task] = trials('lag')
    const [sample] = runHost(mode, [{ ...task.request, scenario: 'late-value', captureReadback: true }], { diagnostic: true, retained: true })
    assert.equal(sample.result?.outcome, 'verified', sample.result?.reason)
    checkReceipt(task, sample.received)
    const frames = sample.calls.filter(c => c.method === 'getState').map(c => c.view)
    assert.deepEqual(frames.map(v => v.fields.编号), ['', '', '', ...Array(4).fill(task.values[0])])
    assert.equal(frames.at(-1).receipt, task.receipt)
    assert.deepEqual(sample.calls.map(c => c.method), [
      'getState', 'getState', 'setValue', 'getState', 'getState', 'setValue', 'getState', 'setValue', 'getState', 'invoke', 'getState',
    ])
    assert.equal(sample.outerCalls, 1)
    assert.equal(sample.result.guardDisarmed, true)
    assert.equal(sample.modelRequests, 0)
  })
}

for (const [provider, model] of [['kimi-coding', 'k3.2-flash'], ['huoshan', 'deepseek-v4.1-flash-1214']]) {
  test(`${provider}: same choice, no selection vs explicit task approval despite an old negative score`, { skip: skipHost }, () => {
    const [plain, single, double] = trials('choice')
    const route = `${provider}/${model}`
    const { route: ignored, ...unselected } = double.request.args
    const requests = [
      { args: { ...unselected, taskId: 'unselected' } },
      ...[double, single, plain].map(({ request }) => ({ args: { ...request.args, route } })),
    ]
    const [off, two, one, exact] = runHost('ptc', requests, { diagnostic: true, retained: true, offlineRoute: { provider, model }, admitted04: false })
    assert.equal(off.result.reason, 'MAIN_DECISION_REQUIRED')
    assert.equal(off.modelRequests, 0)
    assert.deepEqual(off.received.writes, [])
    assert.deepEqual(off.received.confirmations, [])
    for (const [task, sample] of [[double, two], [single, one], [plain, exact]]) {
      assert.equal(sample.result.outcome, 'verified', sample.result.reason)
      checkReceipt(task, sample.received)
      assert.equal(sample.outerCalls, 1)
      assert.equal(sample.modelRequests, task.branches)
      assert.equal(sample.result.modelCalls, task.branches)
      assert.equal(sample.modelSessions, task.branches ? 1 : 0)
      assert.equal(sample.result.route, task.branches ? route : undefined)
      assert.deepEqual(sample.judgments.map(j => j.effort), Array(task.branches).fill('low'))
    }
    assert.deepEqual(two.result.choices, { field: 0, confirm: 1 })
    assert.deepEqual(one.result.choices, { field: 0 })
    assert.equal(exact.result.choices, undefined)
  })
}
