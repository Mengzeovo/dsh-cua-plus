import assert from 'node:assert/strict'
import test from 'node:test'
import { createFormRunner } from '../../../fast-control/forms/task.mjs'
import { snapshot } from '../forms/receipt.mjs'

const task = { enabled: true, taskId: 'trial-031', appHandle: 'app-X', windowId: '123',
  field: '编号', value: 'R031-01',
  extraFields: [{ field: '备注', value: 'N031-02' }, { field: '标题', value: 'T031-03' }],
  confirm: '确认', receipt: 'OK-R031', timeoutMs: 2000 }

// Synthetic receiver: its controls and acceptance rule are independent of the submitted task.
async function submit(input) {
  const target = { appHandle: 'app-X', windowId: '123' }
  const lease = { ...target, guardId: '23e645ac-a01f-4132-ab04-05dc82258b69',
    baselineForegroundRoot: 456, active: true, stopped: false }
  const methods = [], received = [], ids = ['42/11', '42/12', '42/13']
  const fields = ['编号', '备注', '标题'], values = ['', '', '']
  let receipt = 'ready', seq = 0
  const bridge = {
    async arm() { return lease },
    async status() { return snapshot(lease, methods) },
    async disarm() { return { ...lease, active: false } },
  }
  async function call(method, p) {
    assert.equal(p.appHandle, target.appHandle)
    assert.equal(p.windowId, target.windowId)
    if (method === 'getState') {
      const tree = ['- [42/1] Window "sample"',
        ...fields.map((label, i) => `  - [${ids[i]}] Edit valueWritable=true "${label}" = ${JSON.stringify(values[i])} patterns=["Value"]`),
        '  - [42/14] Button "确认" patterns=["Invoke"]',
        `  - [42/15] Text "${receipt}"`].join('\n')
      return { ...target, tree, snapshotId: 'view-' + ++seq, truncated: false, hasUnreadableElements: false,
        windows: [{ windowId: '123', title: 'sample', isOnScreen: true }] }
    }
    assert.equal(p.snapshotId, `fast:${lease.guardId}:view-${seq}`)
    methods.push(method)
    if (method === 'setValue') {
      const i = ids.indexOf(p.elementId)
      assert.notEqual(i, -1)
      values[i] = p.value
    } else {
      assert.equal(method, 'invoke')
      assert.equal(p.elementId, '42/14')
      received.push([...values])
      if (values[0] === 'R031-01' && values[1] === 'N031-02' && values[2] === 'T031-03') receipt = 'OK-R031'
    }
    return { dispatched: true, foregroundChanged: false }
  }
  const run = createFormRunner({ bridge, bind: () => call })
  const report = await run(input, { agent: { id: 'trial' }, signal: new AbortController().signal })
  return { report, received, receipt, methods }
}

test('F+0: a single form request fills three fields and yields one fresh receipt', async t => {
  const { report, received, receipt, methods } = await submit(task)
  const bytes = data => Buffer.byteLength(JSON.stringify(data))
  t.diagnostic(JSON.stringify({ synthetic: true, inputBytes: bytes(task), outputBytes: bytes(report), report }))
  assert.equal(report.outcome, 'verified', report.reason)
  assert.equal(report.verifiedSteps, 4)
  assert.equal(report.modelCalls, 0)
  assert.deepEqual(methods, ['setValue', 'setValue', 'setValue', 'invoke'])
  assert.deepEqual(received, [['R031-01', 'N031-02', 'T031-03']])
  assert.equal(receipt, 'OK-R031')
})
