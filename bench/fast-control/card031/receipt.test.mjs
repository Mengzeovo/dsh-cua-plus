import assert from 'node:assert/strict'
import test from 'node:test'
import { judgeReceipt } from './receipt.mjs'

// Independently hand-worked F+0 example; not a provider run or a desktop recording.
function sample() {
  const target = { taskId: 'unit_1', scenario: 'clear', windowId: '4362', pid: 512 }
  const empty = { 编号: '', 备注: '', 标题: '' }
  const first = { ...empty, 编号: 'R031-01-unit_1' }
  const second = { ...first, 备注: 'N031-02-unit_1' }
  const all = { ...second, 标题: 'T031-03-unit_1' }
  const done = 'OK-R031-unit_1'
  const events = [
    { kind: 'shown', at: 0, fields: empty },
    { kind: 'ready', at: 1, fields: empty },
    { kind: 'write', at: 15, field: '编号', value: first.编号, fields: first },
    { kind: 'write', at: 26, field: '备注', value: second.备注, fields: second },
    { kind: 'write', at: 33, field: '标题', value: all.标题, fields: all },
    { kind: 'confirm', at: 40, button: '确认', fields: all },
    { kind: 'receipt', at: 40, value: done, fields: all, receipt: done },
    { kind: 'closed', at: 70, fields: all, receipt: done },
  ].map(({ fields, ...event }, i) => ({ ...target, seq: i + 1, fields: { ...fields }, receipt: null, ...event }))
  const observations = [empty, first, second, all, all].map((fields, i) => ({
    windowId: '4362', appHandle: 'app-unit', writes: i, fields: { ...fields }, receipt: i === 4 ? done : null,
  }))
  return { ...target, appHandle: 'app-unit', events, observations }
}

test('one clear card: use the independent receipt time, not the final read or close', () => {
  assert.deepEqual(judgeReceipt(sample()), { verified: true, reason: null, receiptAt: 40 })
})

function reject(mutate) {
  const row = sample()
  mutate(row)
  const result = judgeReceipt(row)
  assert.equal(result.verified, false)
  assert.equal(result.receiptAt, null)
  assert.ok(result.reason)
}

test('the launcher, each independent record and each readback must identify the same target', () => {
  for (const [key, wrong] of Object.entries({ taskId: 'other', pid: 513, windowId: '4363', scenario: 'delayed' })) {
    reject(row => { row.events[3][key] = wrong })
    reject(row => { delete row[key] })
  }
  reject(row => { row.observations[2].windowId = '4363' })
  reject(row => { delete row.observations[0].windowId })
  reject(row => { row.observations[3].appHandle = 'different' })
  reject(row => { row.appHandle = 'wrong' })
  reject(row => { delete row.appHandle })
  reject(row => { delete row.observations[2].appHandle })
  reject(row => { row.events = undefined })
  reject(row => { row.observations = [] })
  reject(row => { row.events[2] = null })
  reject(row => { row.observations[0] = null })
})

test('never sort a same-tick event, assume a missing close or accept an extra delivery', () => {
  reject(({ events }) => { [events[5], events[6]] = [events[6], events[5]] })
  reject(({ events }) => { events[4].seq++ })
  reject(({ events }) => { events[5].kind = 'cancel' })
  reject(({ events }) => { events[4].at = 22 })
  reject(({ events }) => { events[6].at = NaN })
  reject(({ events }) => { events[0].at = -1 })
  reject(({ events }) => { for (const e of events) e.at += 42 })
  for (let i = 0; i < 8; i++) {
    reject(({ events }) => events.splice(i, 1))
    reject(({ events }) => events.splice(i, 0, { ...events[i] }))
  }
})

test('judge each write, its full snapshot, exact button, new receipt and stable final state', () => {
  for (const i of [2, 3, 4]) {
    reject(({ events }) => { events[i].field = 'other' })
    reject(({ events }) => { events[i].value = 'partial' })
  }
  for (let i = 0; i < 8; i++) {
    reject(({ events }) => { events[i].fields.备注 = 'drift' })
    reject(({ events }) => { events[i].receipt = i < 6 ? 'OK-R031-unit_1' : null })
  }
  reject(({ events }) => { events[5].button = '确认提交' })
  reject(({ events }) => { events[6].value = 'OK-R031-old' })
})

test('do not trust a successful outcome or a final-only tree; require ordered full readbacks', () => {
  for (let i = 0; i < 5; i++) {
    reject(row => { row.outcome = 'verified'; row.observations.splice(i, 1) })
    reject(({ observations }) => { observations[i].fields.标题 = 'other' })
    reject(({ observations }) => { observations[i].receipt = i < 4 ? 'OK-R031-unit_1' : null })
  }
  reject(({ observations }) => { observations.push(observations[3]) })
  reject(({ observations }) => { observations[2].receipt = 'OK-R031-old' })
  reject(({ observations }) => { observations.reverse() })
  const row = sample()
  row.observations = row.observations.flatMap(frame => [frame, frame])
  assert.equal(judgeReceipt(row).verified, true)
})

function delayedSample(start) {
  const row = sample()
  row.scenario = 'delayed'
  const delayMs = 3000
  const shift = start + delayMs - row.events[1].at
  for (const event of row.events) {
    event.scenario = 'delayed'
    if (event.seq > 1) event.at += shift
  }
  row.events[1].delayStartedAt = start
  row.events[0].fields.标题 = null
  row.observations.unshift({ ...row.observations[0], fields: { 编号: '', 备注: '', 标题: null } })
  return row
}

test('delayed means the third field is initially absent for 3000ms and was observed missing', () => {
  const row = delayedSample(0)
  assert.deepEqual(judgeReceipt(row), { verified: true, reason: null, receiptAt: 3039 })
  row.events[1].at--
  assert.equal(judgeReceipt(row).verified, false)
  row.events[1].at++
  row.observations.shift()
  assert.equal(judgeReceipt(row).verified, false)
  row.events[0].fields.标题 = ''
  assert.equal(judgeReceipt(row).verified, false)
})

test('delayed loading must last three seconds on the target clock even after a long cold bind', () => {
  const startAt = 6649
  const row = delayedSample(startAt)
  const ready = row.events[1]
  for (const start of [undefined, null, NaN, -1, String(startAt), startAt + 1, ready.at + 1]) {
    ready.delayStartedAt = start
    assert.equal(judgeReceipt(row).verified, false, String(start))
  }
  ready.delayStartedAt = startAt
  assert.equal(judgeReceipt(row).verified, true)
})

test('a post-click frame without the receipt cannot replace a pre-click readback', () => {
  reject(({ observations }) => { observations[3].writes = 4 })
  reject(({ observations }) => { observations[4].writes = 3 })
  reject(({ observations }) => { delete observations[2].writes })
  const row = sample()
  const pending = { ...row.observations[3], writes: 4 }
  row.observations.splice(4, 0, pending, pending)
  assert.equal(judgeReceipt(row).verified, true)
  row.observations.splice(5, 0, row.observations[3])
  assert.equal(judgeReceipt(row).verified, false)
})
