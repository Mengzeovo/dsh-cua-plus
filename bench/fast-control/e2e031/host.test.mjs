import test from 'node:test'
import assert from 'node:assert/strict'
import { readHost } from './host.mjs'

const event = (at, kind, data) => ({ taskId: 't', batchId: 'b', version: 'v', at, kind, ...data })
const plan = event(0, 'request.start', { requestId: 'p', role: 'main', phase: 'plan', source: 'fixture', inputBytes: 0 })
const planned = event(3, 'request.end', { requestId: 'p', outputBytes: 6 })
const scan = event(3, 'tool.start', { toolId: 's', requestId: 'p', inputBytes: 4 })
const scanned = event(7, 'tool.end', { toolId: 's' })

test('one completed plan can launch two tools; chunks do not count and finish order does not reorder starts', () => {
  assert.deepEqual(readHost([
    plan,
    event(1, 'chunk', { requestId: 'p' }),
    event(2, 'chunk', { requestId: 'p' }),
    planned, scan,
    event(3, 'tool.start', { toolId: 'w', requestId: 'p' }),
    event(5, 'tool.end', { toolId: 'w', outputBytes: 0 }),
    scanned,
  ]), {
    requests: [{ requestId: 'p', role: 'main', phase: 'plan', source: 'fixture', start: 0, end: 3, inputBytes: 0, outputBytes: 6 }],
    tools: [
      { toolId: 's', requestId: 'p', start: 3, end: 7, inputBytes: 4 },
      { toolId: 'w', requestId: 'p', start: 3, end: 5, outputBytes: 0 },
    ],
  })
})

test('reject duplicate, dangling or unmatched request and tool IDs even at equal times', () => {
  for (const events of [
    [plan, plan, planned], [plan, planned, planned], [plan], [planned],
    [plan, planned, scan, scan, scanned], [plan, planned, scan, scanned, scanned], [plan, planned, scan], [scanned],
    [plan, planned, { ...plan, at: 3 }, planned],
    [plan, planned, scan, scanned, { ...scan, at: 7 }, scanned],
    [{ ...plan, requestId: '' }, { ...planned, requestId: '' }],
    [{ ...scan, toolId: ' ', requestId: undefined }, { ...scanned, toolId: ' ' }],
  ]) assert.throws(() => readHost(events))
})

test('a tool can cite a completed main plan or replan, not a judge, report, unknown or unfinished request', () => {
  for (const events of [
    [scan, scanned], [plan, scan, planned, scanned],
    [{ ...plan, role: 'aux', phase: 'judge' }, planned, scan, scanned],
    [{ ...plan, phase: 'report' }, planned, scan, scanned],
  ]) assert.throws(() => readHost(events))
  assert.equal(readHost([{ ...plan, phase: 'replan' }, planned, scan, scanned]).tools[0].requestId, 'p')
  assert.deepEqual(readHost([
    event(1, 'tool.start', { toolId: 's' }), scanned,
  ]), { requests: [], tools: [{ toolId: 's', start: 1, end: 7 }] })
})

test('preserve auxiliary stubs in start order but never admit unmarked, claimed-live or mislabelled evidence', () => {
  assert.deepEqual(readHost([
    event(0, 'request.start', { requestId: 'j', role: 'aux', phase: 'judge', source: 'stub', payload: 'private' }),
    { ...plan, phase: 'report' }, planned,
    event(4, 'request.end', { requestId: 'j' }),
  ]).requests, [
    { requestId: 'j', role: 'aux', phase: 'judge', source: 'stub', start: 0, end: 4 },
    { requestId: 'p', role: 'main', phase: 'report', source: 'fixture', start: 0, end: 3, inputBytes: 0, outputBytes: 6 },
  ])
  for (const bad of [
    { source: 'live' }, { source: undefined }, { role: 'aux' }, { role: 'unknown' }, { phase: 'judge' }, { phase: 'bad' },
  ]) assert.throws(() => readHost([{ ...plan, ...bad }, planned]))
})

test('reject mixed traces, missing identity, backwards clocks and invalid byte counts without coercion', () => {
  for (const events of [
    [plan, { ...planned, taskId: 't2' }], [plan, { ...planned, batchId: 'b2' }], [plan, { ...planned, version: 'v2' }],
    [{ ...plan, taskId: '' }, { ...planned, taskId: '' }],
    [{ ...plan, at: 4 }, planned], [plan, planned, { ...scan, at: 2 }, scanned],
    [plan, { ...planned, at: NaN }], [plan, { ...planned, at: '3' }],
    [{ ...plan, inputBytes: -1 }, planned], [plan, { ...planned, outputBytes: 0.5 }],
    [plan, planned, { ...scan, inputBytes: null }, scanned], [plan, planned, scan, { ...scanned, outputBytes: '1' }],
  ]) assert.throws(() => readHost(events))
})
