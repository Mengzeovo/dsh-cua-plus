import test from 'node:test'
import assert from 'node:assert/strict'
import { shellSample } from '../lab/test-support/focus-sample.mjs'
import { verifyForm } from './receipt.mjs'

const id = 'rc4-12345678-9000'
function example() {
  const row = shellSample({ id })
  row.after.B.tree += '\n  - [42/9019] Text "ok-focus-rc4-12345678-9000" automationId="9019"'
  row.task = { id, hostPid: 778, started: 5000, ended: 5320,
    isError: false, args: { enabled: true, taskId: 'task-rc4-12345678-9000', appHandle: 'fixture', windowId: '9002',
      field: 'textB', value: 'focus-rc4-12345678-9000', confirm: 'submitB', receipt: 'ok-focus-rc4-12345678-9000', timeoutMs: 15000 },
    report: { outcome: 'verified', writes: 2, modelCalls: 0, observations: 3, guardDisarmed: true } }
  return row
}

test('a verified tool reply alone never proves the confirmation', () => {
  const row = example()
  assert.equal(verifyForm('form', id, row).verified, true)
  row.after.B.tree = row.middle.B.tree
  assert.throws(() => verifyForm('form', id, row), /receipt/)
})

test('missing UI confirmation must stop with unknown, never resend', () => {
  const row = example()
  row.after.B.tree = row.middle.B.tree
  row.task.report.outcome = 'unknown'
  assert.equal(verifyForm('missing-receipt', id, row).verified, false)
  row.task.report.outcome = 'verified'
  assert.throws(() => verifyForm('missing-receipt', id, row))
})

test('delayed requires a missing name in the task itself, followed by a new observation', () => {
  const row = example()
  row.task.fieldSeen = [false, true, true, true]
  row.task.report.observations = 4
  row.streams.B.find(e => e.via === 'TextChanged').nameReady = true
  assert.equal(verifyForm('delayed', id, row).verified, true)
  row.task.fieldSeen[0] = true
  assert.throws(() => verifyForm('delayed', id, row))
})

test('request, provider and original B window must agree even if the task reports success', () => {
  const row = example()
  row.task.args.windowId = row.request.windows.A.windowId
  assert.throws(() => verifyForm('form', id, row))
})

test('a delayed run cannot qualify with an early write before the field has appeared', () => {
  const row = example()
  row.task.fieldSeen = [false, true, true, true]
  row.task.report.observations = 4
  assert.throws(() => verifyForm('delayed', id, row))
})

test('the post-click observation window cannot be shortened to a single sample', () => {
  const row = example()
  row.streams.B.length = 6
  assert.throws(() => verifyForm('form', id, row))
})
