import test from 'node:test'
import assert from 'node:assert/strict'
import { trials, checkReceipt } from './receipt.mjs'

// Fixed receiver transcript, not a reflection of the plugin result or the task payload.
const complete = {
  fields: { 编号: 'R031-01-a0', 备注: 'N031-02-a0', 标题: 'T031-03-a0' },
  writes: [
    { field: '编号', value: 'R031-01-a0' },
    { field: '备注', value: 'N031-02-a0' },
    { field: '标题', value: 'T031-03-a0' },
  ],
  confirmations: ['确认'],
  atConfirmation: [{ 编号: 'R031-01-a0', 备注: 'N031-02-a0', 标题: 'T031-03-a0' }],
  initialReceipt: null, receipt: 'OK-R031-a0',
}

test('F+ needs all three final values and the new receipt for this round', () => {
  const [task] = trials('a')
  checkReceipt(task, complete)
  assert.throws(() => checkReceipt(task, { ...complete, fields: { ...complete.fields, 标题: 'old' } }))
  assert.throws(() => checkReceipt(task, { ...complete, receipt: null }))
  assert.throws(() => checkReceipt(task, { ...complete, initialReceipt: complete.receipt }))
  assert.throws(() => checkReceipt(trials('b')[0], complete))
})

test('final state alone cannot hide a replay, out-of-order edit, or early confirmation', () => {
  const [task] = trials('a')
  for (const change of [
    { writes: [...complete.writes, complete.writes[2]] },
    { writes: complete.writes.toReversed() },
    { confirmations: ['确认', '确认'] },
    { atConfirmation: [{ ...complete.fields, 标题: '' }] },
  ]) assert.throws(() => checkReceipt(task, { ...complete, ...change }))
})

test('semantic groups target 文号, leave 名称 untouched and choose Confirm over Verify', () => {
  const [, one, two] = trials('a')
  assert.deepEqual(one.request.args.fieldChoices, ['文号', '名称'])
  assert.equal(one.request.args.confirmChoices, undefined)
  assert.deepEqual(two.request.args.confirmChoices, ['Verify', 'Confirm'])
  const fields = { 文号: 'R031-01-a2', 名称: '', 备注: 'N031-02-a2', 标题: 'T031-03-a2' }
  const received = {
    fields, atConfirmation: [fields],
    writes: [{ field: '文号', value: fields.文号 }, { field: '备注', value: fields.备注 }, { field: '标题', value: fields.标题 }],
    confirmations: ['Confirm'], initialReceipt: null, receipt: 'OK-R031-a2',
  }
  checkReceipt(two, received)
  assert.throws(() => checkReceipt(two, { ...received, confirmations: ['Verify'] }))
  assert.throws(() => checkReceipt(two, { ...received, fields: { ...fields, 名称: fields.文号 } }))
})

test('delayed and labelled forms require their own new confirmation and receipt', () => {
  for (const [index, scenario] of [[3, 'delayed'], [4, 'static-label']]) {
    const task = trials('a')[index]
    assert.equal(task.request.scenario, scenario)
    const received = JSON.parse(JSON.stringify(complete).replaceAll('-a0', `-a${index}`))
    checkReceipt(task, received)
    assert.throws(() => checkReceipt(task, complete))
    assert.throws(() => checkReceipt(task, { ...received, confirmations: [] }))
  }
})

test('denied third edit leaves exactly two values and no confirmation', () => {
  const task = trials('a').find(t => t.request.scenario === 'third-denied')
  const received = {
    fields: { 编号: 'R031-01-a5', 备注: 'N031-02-a5', 标题: '' },
    writes: [{ field: '编号', value: 'R031-01-a5' }, { field: '备注', value: 'N031-02-a5' }],
    confirmations: [], atConfirmation: [], initialReceipt: null, receipt: null,
  }
  checkReceipt(task, received)
  assert.throws(() => checkReceipt(task, { ...received, confirmations: ['确认'] }))
  assert.throws(() => checkReceipt(task, { ...received, writes: [...received.writes, received.writes[1]] }))
  assert.throws(() => checkReceipt(task, { ...received, fields: { ...received.fields, 标题: 'T031-03-a5' } }))
})

test('unknown means one delivered confirmation and no proof of success; never retry', () => {
  const task = trials('a').find(t => t.request.scenario === 'missing-receipt')
  const received = JSON.parse(JSON.stringify(complete).replaceAll('-a0', '-a6'))
  received.receipt = null
  checkReceipt(task, received)
  assert.throws(() => checkReceipt(task, { ...received, receipt: 'OK-R031-a6' }))
  assert.throws(() => checkReceipt(task, { ...received, confirmations: ['确认', '确认'] }))
  assert.throws(() => checkReceipt(task, { ...received, confirmations: [] }))
})

test('cancellation after the second edit must not issue a third edit or confirm', () => {
  const task = trials('a').find(t => t.request.scenario === 'cancel')
  const received = JSON.parse(JSON.stringify(complete).replaceAll('-a0', '-a7'))
  received.fields.标题 = ''
  received.writes.pop()
  received.confirmations = []
  received.atConfirmation = []
  received.receipt = null
  checkReceipt(task, received)
  assert.throws(() => checkReceipt(task, { ...received, confirmations: ['确认'] }))
  assert.throws(() => checkReceipt(task, { ...received, writes: [...received.writes, { field: '标题', value: 'T031-03-a7' }] }))
})

const empty = { fields: { 编号: '', 备注: '', 标题: '' }, writes: [], confirmations: [], atConfirmation: [],
  initialReceipt: null, receipt: null }

test('duplicate target and extra unauthorized Text must stop before any edit', () => {
  for (const scenario of ['duplicate-field', 'unauthorized-label']) {
    const task = trials('a').find(t => t.request.scenario === scenario)
    checkReceipt(task, empty)
    assert.throws(() => checkReceipt(task, { ...empty, writes: [complete.writes[0]] }))
    assert.throws(() => checkReceipt(task, { ...empty, fields: { ...empty.fields, 备注: 'filled' } }))
  }
})

test('a pre-existing exact receipt is not a new receipt for this task', () => {
  const task = trials('a').find(t => t.request.scenario === 'stale-receipt')
  const received = { ...empty, initialReceipt: 'OK-R031-a10', receipt: 'OK-R031-a10' }
  checkReceipt(task, received)
  assert.throws(() => checkReceipt(task, empty))
  assert.throws(() => checkReceipt(task, { ...received, initialReceipt: null }))
  assert.throws(() => checkReceipt(task, { ...received, confirmations: ['确认'] }))
})
