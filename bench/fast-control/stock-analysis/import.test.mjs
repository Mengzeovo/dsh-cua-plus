import assert from 'node:assert/strict'
import test from 'node:test'
import { runBatch } from '../perf031/protocol.mjs'
import { importPerformance } from './import.mjs'

const candidate = 'sha256:' + 'a'.repeat(64)
const batch = { mode: 'ptc', runId: '031abcde', candidate, compactContext: true }

test('an unavailable host or partial batch supplies no comparable timings', () => {
  for (const run of [() => [], () => { throw new Error('unavailable') }]) {
    const result = importPerformance(runBatch(batch, run), candidate)
    assert.equal(result.accepted, false)
    assert.equal(result.reason, 'batch-failed')
    assert.equal(result.summary, null)
  }
})

// Same result/receiver seam as perf031; no harness, timer, desktop or model invoked.
function delivered({ args, variant }) {
  const aux = args.confirmChoices ? 2 : args.fieldChoices ? 1 : 0
  const writes = [{ field: aux ? '文号' : '编号', value: args.value }, ...args.extraFields]
  const fields = Object.fromEntries(writes.map(({ field, value }) => [field, value]))
  if (aux) fields.名称 = ''
  const read = { method: 'getState', outputBytes: 20 }
  const calls = [read, read, ...Array(aux).fill(read), ...writes.flatMap(() => [{ method: 'setValue' }, read]),
    { method: 'invoke' }, read]
  return { wallMs: variant === 'steps' ? 4 : 3, calls, attempted: calls, outerCalls: 1, inputBytes: 81, outputBytes: 98,
    modelRequests: aux, modelSessions: Number(aux > 0), bridge: { arm: 1, disarm: 1, cancel: 0 },
    judgments: Array(aux).fill({ inputBytes: 64, outputBytes: 32, payloadBytes: 48 }),
    result: { outcome: 'verified', verifiedSteps: 4, guardDisarmed: true, confirmation: 'verified',
      observations: 6 + aux, writes: 4, modelCalls: aux },
    received: { writes, fields, atConfirmation: [fields], initialReceipt: null, receipt: args.receipt,
      confirmations: [aux === 2 ? 'Confirm' : '确认'] } }
}

const complete = opts => runBatch({ ...batch, ...opts }, (_, cases) => cases.map(delivered))

test('import one formal host at a time, with no live or legacy score', () => {
  for (const mode of ['ptc', 'dedicated']) {
    const result = importPerformance(complete({ mode }), candidate)
    assert.equal(result.accepted, true)
    assert.equal(result.mode, mode)
    assert.equal(result.scope, 'synthetic/F+')
    assert.deepEqual(result.live, { S: null, P: null, K: null })
    assert.equal(result.fullTaskSpeedup, null)
    assert.equal(result.summary['F+0'].paired, 30)
    assert.equal(result.summary['F+2'].candidate.totals.auxRequests, 60)
    assert.equal(result.summary['F+2'].candidate.totals.modelInputBytes, 3840)
    assert.equal(result.summary['F+2'].candidate.totals.waitMs, null)
  }
})

test('only the frozen BASE and externally pinned candidate qualify; reject smoke, legacy or live', () => {
  const report = complete()
  for (const change of [complete({ smoke: true }), { provenance: 'measured' }, { mode: 'stock' },
    { baseline: '7a99a8c49cffb62a5b114cb143b76517fbd355af' }, { candidate: 'sha256:' + 'b'.repeat(64) },
    { runId: '' }, { compactContext: 'yes' }, { environment: { host: 'rc.5', receiver: 'live' } }]) {
    assert.equal(importPerformance({ ...report, ...change }, candidate).accepted, false)
  }
  assert.equal(importPerformance(report).accepted, false)
  assert.equal(importPerformance({ ...report, candidate: 'HEAD' }, 'HEAD').accepted, false)
})

test('reject missing, duplicated, shuffled, cross-run or fabricated pairs, including warmup', () => {
  const original = complete()
  for (const mutate of [
    r => r.pairs.pop(), r => { r.pairs[1] = r.pairs[0] }, r => r.pairs.reverse(),
    r => { r.pairs[2].key = '99999999-0-w-03' }, r => { r.pairs[19].order.reverse() },
    r => { r.pairs[40].phase = 'warmup' }, r => { r.pairs[75].group = 'F+1' },
    r => { delete r.pairs[42].base }, r => { r.pairs[77].candidate.receiptOk = false },
    r => { r.pairs[10].base.wallMs = NaN }, r => { r.pairs[38].base.auxRequests = 0 },
    r => { r.pairs[1].base.waitMs = 0 }, r => { r.pairs[45].candidate.attemptedCalls++ },
    r => { r.pairs[85].candidate.inputBytes = -1 }, r => { r.pairs[0].base.verifiedSteps = 2 },
  ]) {
    const report = structuredClone(original)
    mutate(report)
    assert.equal(importPerformance(report, candidate).accepted, false, String(mutate))
  }
})

test('summary must match formal rows, including failure denominators and nearest-rank timings', () => {
  const report = runBatch(batch, (_, cases) => cases.map((item, i) => {
    const sample = delivered(item)
    if (i === 11 || i >= 140) sample.received.confirmations.push('确认')
    return sample
  }))
  const accepted = importPerformance(report, candidate)
  assert.equal(accepted.accepted, true)
  assert.equal(accepted.summary['F+0'].attempts, 30)
  assert.equal(accepted.summary['F+0'].paired, 29)
  assert.equal(accepted.summary['F+0'].candidate.failures.RECEIPT_MISMATCH, 1)
  assert.equal(accepted.summary['F+2'].paired, 0)
  assert.equal(accepted.summary['F+2'].p50.speedup, null)
  for (const mutate of [s => { s['F+0'].attempts = 29 }, s => { s['F+2'].p95.speedup = 11.91 },
    s => { s['F+1'].candidate.totals.inputBytes++ }, s => { delete s['F+2'] }]) {
    const forged = structuredClone(report)
    mutate(forged.summary)
    assert.equal(importPerformance(forged, candidate).accepted, false)
  }
})

test('saved CLI measurements retain their harness identity and may not relabel the compared tools', () => {
  const environment = { host: '0.3.0-rc.4', receiver: 'synthetic', transport: 'in-memory',
    node: '24.15.0', platform: 'win32', arch: 'x64' }
  const comparison = { base: 'one synthetic program using frozen public actions and BASE judgment manager',
    candidate: 'registered cua_fast_form', clock: 'root.tools.execute (ms)', bytes: 'UTF-8',
    judgment: 'kimi-coding/k3.2-flash Low substitute only',
    isolatedContextSpeedup: null, isolatedModelSpeedup: null, endToEndSpeedup: null }
  const report = JSON.parse(JSON.stringify({ ...complete(), harness: 'sha256:' + 'e'.repeat(64), environment, comparison }))
  const result = importPerformance(report, candidate)
  assert.equal(result.accepted, true)
  assert.equal(result.harness, report.harness)
  for (const change of [{ base: 'stock' }, { candidate: 'frozen' }, { judgment: 'live' }, { endToEndSpeedup: 10 }]) {
    const faulty = { ...report, comparison: { ...comparison, ...change } }
    assert.equal(importPerformance(faulty, candidate).accepted, false)
  }
})
