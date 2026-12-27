import test from 'node:test'
import assert from 'node:assert/strict'
import { runBatch } from './protocol.mjs'

const batch = { runId: '031abcde', mode: 'ptc', candidate: 'sha256:' + 'a'.repeat(64) }

test('one ordered host batch per mode: 5 warmup + 30 alternating pairs per F+ group, missing kept', () => {
  const calls = []
  const report = runBatch(batch, (mode, cases) => { calls.push({ mode, cases }); return [] })
  assert.equal(calls.length, 1)
  const [{ mode, cases }] = calls
  assert.equal(mode, 'ptc')
  assert.equal(cases.length, 210)
  assert.equal(new Set(cases.map(c => c.args.taskId)).size, 210)
  assert.equal(new Set(cases.map(c => c.args.receipt)).size, 210)
  assert.equal(report.pairs.length, 105)
  for (const [i, group] of ['F+0', 'F+1', 'F+2'].entries()) {
    const rows = report.pairs.filter(p => p.group === group)
    assert.equal(rows.filter(p => p.phase === 'warmup').length, 5)
    assert.equal(rows.filter(p => p.phase === 'measured').length, 30)
    assert.deepEqual(rows[5].order, ['base', 'candidate'])
    assert.deepEqual(rows[6].order, ['candidate', 'base'])
    const tasks = cases.slice(i * 70 + 10, i * 70 + 14)
    assert.deepEqual(tasks.map(t => t.variant), ['steps', 'candidate', 'candidate', 'steps'])
    for (const { args } of tasks) {
      assert.deepEqual([args.field, ...args.extraFields.map(e => e.field), args.confirm], ['编号', '备注', '标题', '确认'])
      assert.deepEqual(args.fieldChoices, i ? ['文号', '名称'] : undefined)
      assert.deepEqual(args.confirmChoices, i === 2 ? ['Verify', 'Confirm'] : undefined)
      assert.equal(args.route, i ? 'kimi-coding/k3.2-flash' : undefined)
    }
    assert.equal(rows[5].base.reason, 'MISSING_RESULT')
    assert.equal(rows[5].candidate.wallMs, null)
    assert.equal(report.summary[group].attempts, 30)
    assert.equal(report.summary[group].paired, 0)
    assert.equal(report.summary[group].p50.speedup, null)
  }
})
// Public receiver output captured in the same shape as forms-host/fixture.mjs (all values synthetic).
function delivered({ args, variant }, index) {
  const aux = args.confirmChoices ? 2 : args.fieldChoices ? 1 : 0
  const writes = [{ field: aux ? '文号' : '编号', value: args.value }, ...args.extraFields]
  const fields = Object.fromEntries(writes.map(e => [e.field, e.value]))
  if (aux) fields.名称 = ''
  const observed = { method: 'getState', outputBytes: 20 }
  const calls = [observed, observed, ...writes.flatMap(() => [{ method: 'setValue' }, observed]), { method: 'invoke' }, observed]
  for (let i = 0; i < aux; i++) calls.splice(2, 0, observed)
  return {
    wallMs: (variant === 'steps' ? 2 : 1) * (Math.floor(index / 2) + 1), outerCalls: 1, isError: false, inputBytes: 81, outputBytes: 98,
    calls, attempted: calls, bridge: { arm: 1, status: 9 + 2 * aux, disarm: 1, cancel: 0 },
    result: { outcome: 'verified', verifiedSteps: 4, reason: 'OK', confirmation: 'verified', guardDisarmed: true,
      observations: 6 + aux, writes: 4, modelCalls: aux },
    received: { writes, fields, confirmations: [aux === 2 ? 'Confirm' : '确认'], atConfirmation: [{ ...fields }], initialReceipt: null, receipt: args.receipt },
    modelRequests: aux, modelSessions: aux ? 1 : 0,
    judgments: Array.from({ length: aux }, (_, i) => ({ inputBytes: 64, outputBytes: 32, payloadBytes: 48, priorDecisions: i })),
  }
}

test('a verified result needs independent ordered writes, exact confirmation state and a fresh receipt', () => {
  const report = runBatch(batch, (_, cases) => {
    const rows = cases.map(delivered)
    rows[11].received.atConfirmation[0].标题 = ''
    rows[12].received.confirmations.push('确认')
    rows[14].received.initialReceipt = rows[14].received.receipt
    rows[16].received.fields.备注 = 'wrong'
    rows[18].received.writes.push(rows[18].received.writes[0])
    rows[20].result = { outcome: 'unknown', reason: 'TIMEOUT' }
    return rows
  })
  const pairs = report.pairs
  assert.equal(pairs[5].base.ok, true)
  for (const row of [pairs[5].candidate, pairs[6].candidate, pairs[7].base, pairs[8].candidate, pairs[9].base]) {
    assert.equal(row.ok, false)
    assert.equal(row.receiptOk, false)
    assert.equal(row.reason, 'RECEIPT_MISMATCH')
  }
  assert.equal(pairs[10].candidate.ok, false)
  assert.equal(pairs[10].candidate.reason, 'TIMEOUT')
  assert.equal(pairs[10].candidate.receiptOk, true)
  assert.equal(report.summary['F+0'].paired, 24)
})

test('host and judgment metrics stay separate; unavailable end-to-end costs stay null', () => {
  const report = runBatch(batch, (_, cases) => {
    const rows = cases.map(delivered)
    rows[151].modelRequests = 3
    rows[152].result.observations = 4
    rows[154].modelSessions = 2
    return rows
  })
  const row = report.pairs[75].base
  assert.equal(row.outerCalls, 1)
  assert.equal(row.internalCalls, 12)
  assert.equal(row.observations, 8)
  assert.equal(row.writes, 4)
  assert.equal(row.stateBytes, 160)
  assert.equal(row.mainRequests, 0)
  assert.equal(row.auxRequests, 2)
  assert.equal(row.modelSessions, 1)
  assert.equal(row.modelInputBytes, 128)
  assert.equal(row.modelOutputBytes, 64)
  assert.equal(row.payloadBytes, 96)
  assert.equal(row.inputBytes, 81)
  assert.equal(row.outputBytes, 98)
  assert.equal(row.waitMs, null)
  assert.equal(row.planningRequests, null)
  assert.equal(row.finalRequests, null)
  assert.equal(row.realModelMs, null)
  assert.equal(report.pairs[75].candidate.reason, 'COUNT_MISMATCH')
  assert.equal(report.pairs[76].candidate.reason, 'COUNT_MISMATCH')
  assert.equal(report.pairs[77].base.reason, 'COUNT_MISMATCH')
  assert.equal(report.pairs[5].base.modelInputBytes, 0)
})

test('nearest ranks use only complete measured pairs; no ratio on an empty or zero denominator', () => {
  const report = runBatch(batch, (_, cases) => {
    const rows = cases.map(delivered)
    rows[0].wallMs = 5000 // warmup
    rows[10].wallMs = 9000 // partner failed
    rows[11].isError = true
    for (const row of rows.slice(70, 140)) row.wallMs = 0
    return rows
  })
  const group = report.summary['F+0']
  assert.equal(group.paired, 29)
  assert.equal(group.base.successes, 30)
  assert.equal(group.candidate.successes, 29)
  assert.deepEqual(group.candidate.failures, { HOST_ERROR: 1 })
  assert.deepEqual(group.p50, { baseMs: 42, candidateMs: 21, savedMs: 21, speedup: 2 })
  assert.deepEqual(group.p95, { baseMs: 68, candidateMs: 34, savedMs: 34, speedup: 2 })
  assert.equal(report.summary['F+1'].p50.speedup, null)
  assert.equal(report.summary['F+2'].candidate.totals.auxRequests, 60)
})

test('offline host failures keep the whole denominator and never echo host errors or claim requests', () => {
  const failed = runBatch(batch, () => { throw new Error('private local details') })
  assert.equal(failed.batchError, 'HOST_UNAVAILABLE')
  assert.doesNotMatch(JSON.stringify(failed), /private local/)
  for (const group of Object.values(failed.summary)) {
    assert.equal(group.attempts, 30)
    assert.equal(group.paired, 0)
    assert.equal(group.base.failures.MISSING_RESULT, 30)
    assert.equal(group.candidate.totals.mainRequests, null)
    assert.equal(group.p95.savedMs, null)
  }
})

test('a one-round connection check is not an importable timing matrix', () => {
  const smoke = runBatch({ ...batch, smoke: true, compactContext: true }, (mode, cases, options) => {
    assert.deepEqual(options, { compactContext: true })
    return cases.map(delivered)
  })
  assert.equal(smoke.schema, 'perf031-smoke/v1')
  assert.equal(smoke.batchError, null)
  assert.equal(smoke.pairs.length, 3)
  assert.deepEqual(smoke.pairs.map(p => p.candidate.auxRequests), [0, 1, 2])
  assert.equal(smoke.summary, null)
})

test('matched counters cannot hide a missing readback, a fourth edit, or a missing attempt log', () => {
  const report = runBatch(batch, (_, cases) => {
    const rows = cases.map(delivered)
    rows[11].calls.pop()
    rows[11].result.observations--
    rows[12].calls.find(c => c.method === 'invoke').method = 'setValue'
    delete rows[14].attempted
    return rows
  })
  for (const row of [report.pairs[5].candidate, report.pairs[6].candidate, report.pairs[7].base]) {
    assert.equal(row.ok, false)
    assert.equal(row.reason, 'COUNT_MISMATCH')
  }
})
