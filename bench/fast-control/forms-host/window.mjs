import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { snapshot } from '../forms/receipt.mjs'

const bytes = value => Buffer.byteLength(JSON.stringify(value))

// The receiving side records actual target IDs and values. Never infer them from the form result.
export function windowFixture({ args, scenario = 'normal', lateWrite = scenario === 'late-value' ? 1 : 0, captureReadback = false }, record) {
  const controller = new AbortController()
  const target = { appHandle: args.appHandle, windowId: args.windowId }
  const lease = { ...target, guardId: randomUUID(), active: true, stopped: false, baselineForegroundRoot: 99 }
  const edits = args.fieldChoices ? ['文号', '名称'] : ['编号']
  if (args.extraFields) edits.push('备注', '标题')
  const buttons = args.confirmChoices ? ['Verify', 'Confirm'] : ['确认']
  if (scenario === 'duplicate-field') edits.push(edits[0])
  const captions = scenario === 'static-label' ? ['备注', '标题'] : scenario === 'unauthorized-label' ? ['额外说明'] : []
  if (scenario === 'punctuated-label' && args.extraFields) captions.push('标题：')
  const initialReceipt = scenario === 'stale-receipt' ? args.receipt : null
  const fields = Object.fromEntries(edits.map(label => [label, '']))
  const received = { fields, writes: [], confirmations: [], atConfirmation: [], initialReceipt, receipt: initialReceipt }
  const calls = [], methods = []
  const counts = { arm: 0, status: 0, disarm: 0, cancel: 0 }
  let views = 0, pendingReceipt = false
  const bridge = {
    arm() { counts.arm++; return lease },
    status() {
      counts.status++
      if (scenario === 'cancel' && received.writes.length === (args.extraFields ? 2 : 1) &&
          calls.at(-1)?.method === 'getState') controller.abort()
      return snapshot(lease, methods)
    },
    cancel() { counts.cancel++; return { ...lease, stopped: true } },
    disarm() { counts.disarm++; return { ...lease, active: false } },
  }
  function receive({ method, params }) {
    const call = { method, params }
    calls.push(call)
    assert.equal(params.appHandle, target.appHandle)
    assert.equal(params.windowId, target.windowId)
    let value, visible
    const previous = received.receipt
    if (method === 'getState') {
      if (pendingReceipt) {
        if (calls.at(-2)?.method === 'getState') received.receipt = args.receipt
      }
      // The receiver already has the value; UIA exposes its previous view for one fresh sample.
      const late = received.writes.length === lateWrite && calls.at(-2)?.method === 'setValue'
      visible = late ? { ...fields, [received.writes.at(-1).field]: '' } : fields
      if (captureReadback) call.view = { fields: { ...visible }, receipt: received.receipt }
      const tree = ['- [42/202] Window "PRIVATE_TREE"',
        ...edits.map((label, i) => `  - [42/2${i}] Edit valueWritable=true "${label}" = ${JSON.stringify(visible[label])}`),
        ...captions.map((label, i) => `  - [42/4${i}] Text "${label}"`),
        ...(scenario === 'missing-button' || (scenario === 'late-button' && views < 2) ? [] : buttons)
          .map((label, i) => `  - [42/3${i}] Button "${label}"`),
        `  - [42/25] Text ${JSON.stringify(received.receipt ?? 'ready')}`].join('\n')
      value = { ...target, tree, snapshotId: 'view-' + ++views, truncated: false, hasUnreadableElements: false,
        windows: [{ windowId: target.windowId, title: 'PRIVATE_TREE', isOnScreen: true }] }
    } else {
      assert.equal(params.snapshotId, `fast:${lease.guardId}:view-${views}`)
      methods.push(method)
      if (method === 'setValue') {
        const field = edits.find((_, i) => `42/2${i}` === params.elementId)
        assert.ok(field)
        fields[field] = params.value
        received.writes.push({ field, value: params.value })
        record?.('write', { ...target, field, value: params.value })
      } else {
        assert.equal(method, 'invoke')
        const button = buttons.find((_, i) => `42/3${i}` === params.elementId)
        assert.ok(button)
        received.confirmations.push(button)
        received.atConfirmation.push({ ...fields })
        record?.('confirm', { ...target, button })
        if (button !== 'Verify' && scenario !== 'missing-receipt') {
          if (scenario === 'delayed') pendingReceipt = true
          else received.receipt = args.receipt
        }
      }
      value = { dispatched: true, foregroundChanged: false }
    }
    call.outputBytes = bytes(value)
    if (previous !== received.receipt) record?.('receipt', { ...target, value: received.receipt })
    if (visible) record?.('observe', { ...target, fields: { ...visible }, receipt: received.receipt, outputBytes: call.outputBytes })
    return value
  }
  return { scenario, receive, bridge, controller, expiresAtMs: Date.now() + 30000,
    sample: { received, calls, attempted: [], bridge: counts, modelRequests: 0, modelSessions: 0, judgments: [] } }
}
