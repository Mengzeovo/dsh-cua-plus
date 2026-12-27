import assert from 'node:assert/strict'
import test from 'node:test'
import { judgeReceipt } from './receipt.mjs'

// Independent F+0 example. The receiver is not reconstructed from tool or event data.
function trial() {
  const empty = { 编号: '', 备注: '', 标题: '' }
  const first = { ...empty, 编号: 'R031-01-A' }
  const second = { ...first, 备注: 'N031-02-A' }
  const filled = { ...second, 标题: 'T031-03-A' }
  const observe = (at, fields, receipt = null) => ({ kind: 'observe', at, fields: { ...fields }, receipt })
  const events = [
    observe(0, empty),
    { kind: 'write', at: 1, field: '编号', value: 'R031-01-A' },
    observe(2, first),
    { kind: 'write', at: 3, field: '备注', value: 'N031-02-A' },
    observe(4, second),
    { kind: 'write', at: 5, field: '标题', value: 'T031-03-A' },
    observe(6, filled),
    { kind: 'confirm', at: 7, button: '确认' },
    observe(8, filled),
    { kind: 'receipt', at: 9, value: 'OK-R031-A' },
    observe(10, filled, 'OK-R031-A'),
  ].map(event => ({ ...event, taskId: 'A', batchId: 'b', version: 'v1', toolId: 'f' }))
  const received = {
    fields: { ...filled }, initialReceipt: null, receipt: 'OK-R031-A',
    writes: [{ field: '编号', value: 'R031-01-A' }, { field: '备注', value: 'N031-02-A' },
      { field: '标题', value: 'T031-03-A' }],
    confirmations: ['确认'], atConfirmation: [{ ...filled }],
  }
  return { taskId: 'A', mode: 'execution', events, received }
}

test('F+0 reports the receipt event, not a delayed final observation or a tool exit', () => {
  assert.deepEqual(judgeReceipt(trial()), { verified: true, reason: null, receiptAt: 9 })
})

function rejected(run, detail) {
  const result = judgeReceipt(run)
  assert.equal(result.verified, false, detail)
  assert.equal(result.receiptAt, null, detail)
  assert.ok(typeof result.reason === 'string' && result.reason.length > 0, detail)
}

test('a tool success cannot substitute for a fresh, unique, independently recorded delivery', () => {
  for (const change of [
    run => { delete run.received },
    run => { run.received.initialReceipt = 'OK-R031-A' },
    run => { run.received.receipt = 'OK-R031-B' },
    run => { run.received.fields.备注 = 'drift' },
    run => { run.received.atConfirmation[0].标题 = '' },
    run => { run.received.confirmations.push('确认') },
    run => { run.received.confirmations[0] = 'Confirm' },
    run => { run.received.writes.reverse() },
    run => { run.taskId = 'other' },
  ]) {
    const run = trial()
    run.events.push({ kind: 'tool.end', at: 11, toolId: 'f', outcome: 'verified' })
    change(run)
    rejected(run, String(change))
  }
})

test('F+0 requires ordered writes and full observation before the first and after every edit', () => {
  for (const change of [
    events => events.splice(0),
    events => events.shift(),
    events => events.splice(4, 1),
    events => events.splice(1, 2, events[0], events[1]), // same totals, first read moved before write
    events => events.splice(6, 1),
    events => { events[1].field = '备注' },
    events => { events[3].value = 'N031-02-B' },
    events => { events[0].fields.标题 = 'prefilled' },
    events => { events[4].fields.编号 = '' },
    events => { delete events[6].fields.备注 },
    events => { events[10].fields.标题 = 'drift' },
    events => events.splice(7, 0, ...events.slice(1, 7)),
  ]) {
    const run = trial()
    change(run.events)
    rejected(run, String(change))
  }
})

test('one exact confirmation must precede one new receipt and its final readback, including ties', () => {
  const tied = trial()
  tied.events.at(-1).at = 9
  assert.deepEqual(judgeReceipt(tied), { verified: true, reason: null, receiptAt: 9 })
  for (const change of [
    events => events.splice(7, 1),
    events => { events[7].button = '确认副本' },
    events => events.splice(8, 0, events[7]),
    events => { events[4].receipt = 'OK-R031-A' },
    events => events.splice(9, 1),
    events => events.splice(9, 0, events[9]),
    events => { events[9].value = 'OK-R031-B' },
    events => { events[9].at = 6 },
    events => { events[9].at = 11 },
    events => { events[8].receipt = 'OK-R031-A' },
    events => events.pop(),
    events => { events[10].receipt = null },
    events => events.splice(7, 3, { ...events[9], at: 7 }, events[7]),
  ]) {
    const run = trial()
    change(run.events)
    rejected(run, String(change))
  }
})

test('cancel or denial is terminal; replaying a complete sequence cannot mask either', () => {
  for (const kind of ['cancel', 'denied']) {
    const run = trial()
    run.events.splice(5, 0, { ...run.events[5], kind, at: 4 })
    rejected(run, kind)
  }
})

test('single-target defaults allow omitted target and button but never a conflicting identity', () => {
  const run = trial()
  delete run.events[7].button
  run.events[0].windowId = '123'
  run.events[1].appHandle = 'app-X'
  assert.equal(judgeReceipt(run).verified, true)
  for (const mismatch of [{ appHandle: 'app-Y' }, { windowId: '456' }, { taskId: 'B' }, { toolId: '' }]) {
    const run = trial()
    Object.assign(run.events[3], mismatch)
    rejected(run, JSON.stringify(mismatch))
  }
})

test('a recorded receipt may precede visibility but must appear and remain on screen', () => {
  const run = trial()
  const waiting = { ...run.events[8], at: 9 }
  run.events.splice(10, 0, waiting)
  assert.deepEqual(judgeReceipt(run), { verified: true, reason: null, receiptAt: 9 })
  rejected({ ...run, events: run.events.slice(0, -1) }, 'receipt never visible')
  run.events.push({ ...waiting, at: 11 })
  rejected(run, 'visible receipt disappeared')
  run.events.push({ ...run.events[11], at: 12 })
  rejected(run, 'later appearance cannot repair a retracted receipt')
})
