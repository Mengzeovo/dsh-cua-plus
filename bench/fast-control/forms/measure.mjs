// Offline runner only, not UIA or a live model. Usage: node bench/fast-control/forms/measure.mjs <clean baseline checkout> [cpu|wait]
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createFormRunner } from '../../../fast-control/forms/task.mjs'
import { snapshot } from './receipt.mjs'

const [, , base, mode = 'cpu'] = process.argv
assert.ok(base && ['cpu', 'wait'].includes(mode), 'supply baseline checkout and cpu or wait')
const before = await import(pathToFileURL(resolve(base, 'fast-control/forms/task.mjs')))
assert.notEqual(before.createFormRunner, createFormRunner, 'baseline must be a separate checkout')
const versions = { before: before.createFormRunner, after: createFormRunner }
const target = { appHandle: 'app-X', windowId: '123' }
const plan = { enabled: true, taskId: 'one', ...target, field: 'textB', value: 'case-31', confirm: 'submitB', receipt: 'ok-case-31', timeoutMs: 15000 }
const lease = { ...target, guardId: '23e645ac-a01f-4132-ab04-05dc82258b69', baselineForegroundRoot: 456, active: true, stopped: false }
const sample = { ...target, truncated: false, hasUnreadableElements: false, windows: [{ windowId: '123', title: 'sample', isOnScreen: true }] }

// Render before timing. Each snapshot has a new ID, including visually identical ones.
function form(count) {
  const others = Array.from({ length: count - 1 }, (_, i) =>
    `  - [42/${100 + i}] Edit valueWritable=true "Entry ${i}" = "row-${i}" automationId="f${i}"`)
  return [0, 1, 2, 3].map(stage => [
    '- [42/5] Window "sample"', ...others,
    `  - [42/11] Edit valueWritable=true selectionWritable=true "${stage ? plan.field : 'pending'}" = "${stage >= 2 ? plan.value : ''}" automationId="textB"`,
    '  - [42/12] Button "submitB" automationId="submitB" patterns=["Invoke"]',
    `  - [42/13] Text "${stage === 3 ? plan.receipt : 'ready'}"`,
  ].join('\r\n'))
}

function trial(create, trees, fieldMs, receiptMs) {
  const writes = []
  let reads = 0, checks = 0, confirmedAt, start
  const run = create({
    bridge: {
      async arm() { return lease },
      async status() { checks++; return snapshot(lease, writes) },
      async disarm() { return { ...lease, active: false } },
    },
    bind: () => async (method, p) => {
      if (method === 'getState') {
        const now = performance.now()
        const stage = !writes.length ? Number(now - start >= fieldMs)
          : 2 + Number(confirmedAt !== undefined && now - confirmedAt >= receiptMs)
        return { ...sample, tree: trees[stage], snapshotId: 'v-' + ++reads }
      }
      assert.equal(p.snapshotId, `fast:${lease.guardId}:v-${reads}`)
      assert.equal(p.elementId, writes.length ? '42/12' : '42/11')
      if (method === 'setValue') assert.equal(p.value, plan.value)
      if (method === 'invoke') confirmedAt = performance.now()
      writes.push(method)
      return { dispatched: true, foregroundChanged: false }
    },
  })
  return async () => {
    const exec = { agent: {}, signal: new AbortController().signal }
    start = performance.now()
    const r = await run(plan, exec)
    const ms = performance.now() - start
    assert.equal(r.outcome, 'verified', JSON.stringify(r))
    assert.deepEqual(writes, ['setValue', 'invoke'])
    assert.equal(r.modelCalls, 0)
    assert.equal(r.observations, reads)
    assert.ok(r.guardDisarmed && r.verifiedSteps === 2)
    return { ms, reads, checks }
  }
}

function summarize(rows) {
  const sorted = rows.map(r => r.ms).sort((a, b) => a - b)
  const rank = p => +sorted[Math.ceil(sorted.length * p) - 1].toFixed(4)
  const mean = key => +(rows.reduce((a, b) => a + b[key], 0) / rows.length).toFixed(2)
  return { n: rows.length, p50: rank(.5), p95: rank(.95), meanReads: mean('reads'), meanChecks: mean('checks') }
}

const suites = mode === 'cpu' ? [[1, 0, 0, 100], [50, 0, 0, 30], [240, 0, 0, 10]]
  : [[1, 10, 0, 1], [1, 0, 10, 1], [1, 60, 60, 1], [1, 250, 0, 1], [1, 3000, 0, 1]]
const results = []
for (const [fields, fieldMs, receiptMs, batch] of suites) {
  const trees = form(fields)
  const rows = { before: [], after: [] }
  const waves = mode === 'cpu' ? 12 : fieldMs === 3000 ? 2 : 6
  for (const create of Object.values(versions)) {
    for (let i = 0; i < 20; i++) await trial(create, trees, 0, 0)()
  }
  for (let i = 0; i < waves; i++) {
    for (const lane of i % 2 ? ['after', 'before'] : ['before', 'after']) {
      for (let j = 0; j < batch; j++) rows[lane].push(await trial(versions[lane], trees, fieldMs, receiptMs)())
    }
  }
  results.push({ fields, fieldMs, receiptMs, before: summarize(rows.before), after: summarize(rows.after) })
}
console.log(JSON.stringify({ scope: 'offline form only, synthetic I/O, milliseconds', node: process.version, mode, results }, null, 2))
