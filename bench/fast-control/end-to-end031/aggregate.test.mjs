import test from 'node:test'
import assert from 'node:assert/strict'
import { createMeter } from './meter.mjs'
import { summarizeArm, compareArms, quantileMethod } from './aggregate.mjs'

let clock = 1000
function makeRun(pairKey, side, opts = {}) {
  clock = 1000 + (opts.offset || 0)
  const m = createMeter({
    batchId: opts.batchId || 'b-offline',
    version: opts.version || 'abc1234commit',
    taskId: opts.taskId || 'task-' + pairKey,
    clock: () => clock,
    clockId: opts.clockId || 'pc-clock-1',
    modelBoundary: opts.modelBoundary || 'metered',
    executionClass: opts.executionClass || 'offline-stub',
    meta: { pairKey, side },
  })
  m.mark('user-initiated')
  clock += opts.toReceipt ?? 200
  if (opts.indepReceipt !== false) m.mark('notification', { basis: 'independent-oracle' })
  if (opts.answer !== false) { clock += opts.toAnswerExtra ?? 50; m.mark('final-answer') }
  const verdict = 'verified' in opts ? opts.verified : true
  if (verdict !== null && verdict !== undefined) m.setOracleVerdict(verdict)
  if (opts.timeout) m.mark('timeout')
  if (opts.cancelled) m.mark('cancelled')
  return m.snapshot()
}

test('quantileMethod is documented linear-type7', () => {
  assert.equal(quantileMethod, 'linear-type7')
})

test('summarizeArm keeps all outcomes in total denominator and nulls unknown sums rather than 0', () => {
  const ok1 = makeRun('k1', 'S', { toReceipt: 100, toAnswerExtra: 20 })
  const ok2 = makeRun('k2', 'S', { toReceipt: 200, toAnswerExtra: 40 })
  const fail = makeRun('k3', 'S', { verified: false })
  const to = makeRun('k4', 'S', { timeout: true, verified: null, answer: false })
  const cancel = makeRun('k5', 'S', { cancelled: true, verified: null })
  const a = summarizeArm([ok1, ok2, fail, to, cancel])
  assert.equal(a.total, 5)
  assert.equal(a.verifiedCount, 2)
  assert.deepEqual(a.outcomes, { verified: 2, failed: 1, timeout: 1, cancelled: 1, denied: 0, unknown: 0 })
  assert.equal(a.userToIndependentReceiptMs.count, 2)
  assert.equal(a.userToIndependentReceiptMs.p50, 150)
  assert.equal(a.userToIndependentReceiptMs.p95, 195)
  assert.equal(a.userToFinalAnswerMs.p50, 180)
  assert.equal(a.mainActualSends.complete, false)
  assert.equal(a.mainActualSends.sum, null)
  assert.ok(a.mainActualSends.unknownRuns >= 1)
})

test('compareArms pairs only common verified runs, computes pair deltas and preserves unmatched/failure counts', () => {
  const s1 = makeRun('p1', 'S', { toReceipt: 200, toAnswerExtra: 100 })
  const p1 = makeRun('p1', 'P', { toReceipt: 100, toAnswerExtra: 50 })
  const s2 = makeRun('p2', 'S', { toReceipt: 300, toAnswerExtra: 100 })
  const p2 = makeRun('p2', 'P', { toReceipt: 150, toAnswerExtra: 50 })
  const s3Fail = makeRun('p3', 'S', { verified: false, toReceipt: 10 })
  const p3Ok = makeRun('p3', 'P', { verified: true, toReceipt: 10 })
  const sOnly = makeRun('p4', 'S', { verified: true })
  const cmp = compareArms([s1, s2, s3Fail, sOnly], [p1, p2, p3Ok])
  assert.equal(cmp.pairing.totalPairKeys, 4)
  assert.equal(cmp.pairing.commonKeys, 3)
  assert.equal(cmp.pairing.commonCorrectKeys, 2)
  assert.equal(cmp.pairing.excludedByOutcome, 1)
  assert.deepEqual(cmp.pairing.unmatchedS, ['p4'])
  assert.deepEqual(cmp.pairing.unmatchedP, [])
  const m = cmp.metrics.userToIndependentReceiptMs
  assert.equal(m.count, 2)
  assert.equal(m.S.p50, 250)
  assert.equal(m.P.p50, 125)
  assert.deepEqual(m.pairDeltaPminusS, { p50: -125, p95: -102.5, min: -150, max: -100 })
  assert.equal(cmp.quantileMethod, 'linear-type7')
  const row = cmp.table.find((r) => r.metric === 'userToIndependentReceiptMs')
  assert.ok(row && 'S' in row && 'P' in row && 'change' in row && 'evidence' in row)
})

test('compareArms rejects cross executionClass, cross batchId, cross taskId on same pairKey, version mismatch and duplicates', () => {
  const base = (k, side, extra = {}) => makeRun(k, side, extra)
  assert.throws(() => compareArms([base('k', 'S', { executionClass: 'offline-stub' })], [base('k', 'P', { executionClass: 'real-model' })]), /executionClass-mismatch/)
  assert.throws(() => compareArms([base('k', 'S', { batchId: 'b1' })], [base('k', 'P', { batchId: 'b2' })]), /batch-mismatch/)
  assert.throws(() => compareArms([base('k', 'S', { taskId: 'task-A' })], [base('k', 'P', { taskId: 'task-B' })]), /task-mismatch/)
  const v1 = base('k', 'S', { version: 'v1' })
  const v2 = base('k2', 'S', { version: 'v2' })
  assert.throws(() => summarizeArm([v1, v2], { expectedVersion: 'v1' }), /version-mismatch/)
  assert.throws(() => summarizeArm([v1, v1]), /duplicate-pair-key/)
})

test('missing user-initiated never falls back to driver-start, and fake zero never replaces unknown', () => {
  clock = 500
  const m = createMeter({ batchId: 'b', version: 'v1', taskId: 't-nouser', clock: () => clock, clockId: 'c' })
  m.mark('driver-start')
  clock += 100
  m.mark('notification', { basis: 'independent-oracle' })
  m.setOracleVerdict(true)
  const noUser = m.snapshot()
  const sum = summarizeArm([noUser])
  assert.equal(sum.userToIndependentReceiptMs.count, 0)
  assert.equal(sum.driverToIndependentReceiptMs.p50, 100)
  assert.equal(sum.missingUserInitiated, 1)
  // Model attempt with chunk but no physical-send -> mainActualSends null, sum stays null (not 0)
  clock = 10
  const m2 = createMeter({ batchId: 'b', version: 'v1', taskId: 't-chunk', clock: () => clock, clockId: 'c' })
  m2.mark('user-initiated')
  m2.mark('model-attempt-start', { requestId: 'r1', role: 'main' })
  m2.mark('model-attempt-end', { requestId: 'r1', role: 'main', outcome: 'completed', chunkCount: 3, finishReasonKind: 'stop' })
  const s2 = summarizeArm([m2.snapshot()])
  assert.equal(s2.mainActualSends.sum, null)
  assert.equal(s2.mainActualSends.observedSum, 0)
})

test('zero-model clean boundary gives exact zero with explicit basis', () => {
  clock = 10
  const m = createMeter({ batchId: 'z', version: 'v1', taskId: 't', clock: () => clock, clockId: 'c', modelBoundary: 'observed-zero', executionClass: 'zero-model' })
  m.mark('user-initiated')
  clock += 50
  m.mark('notification', { basis: 'independent-oracle' })
  m.setOracleVerdict(true)
  const s = summarizeArm([m.snapshot()])
  assert.equal(s.mainActualSends.sum, 0)
  assert.equal(s.mainActualSends.complete, true)
  assert.equal(s.zeroModelCleanRuns, 1)
})
test('meta allowlist blocks credential/prompt/model keys and non-loop defaults to unknown role', async () => {
  clock = 1
  const m = createMeter({ batchId: 'b', version: 'v1', taskId: 't', clock: () => clock, clockId: 'c', meta: { pairKey: 'pk-1', side: 'S', credential: 'sk-secret-1', prompt: 'secret prompt', apiKey: 'sk-secret-2', model: 'gpt-secret' } })
  const snapMeta = m.snapshot().meta
  assert.deepEqual(snapMeta, { pairKey: 'pk-1', side: 'S' })
  assert.equal(JSON.stringify(m.snapshot()).includes('sk-secret'), false)
  // attachLlmStream: non-loop without classifyRequest -> role unknown
  const handlers = []
  const ctx = { on(name, fn) { handlers.push(fn); return () => {} } }
  m.attachLlmStream(ctx, { isAgentLoopRequest: (o) => o.loop === true })
  await (async () => { for await (const c of handlers[0]({ loop: false }, () => (async function* () { yield { type: 'finish', reason: { kind: 'stop' } } })())) {} })()
  const s = m.summary()
  assert.equal(s.model.logical.main, 0)
  assert.equal(s.model.logical.aux, 0)
  assert.equal(s.model.logical.unknown, 1)
})

test('corrupt clock cannot promote an oracle, duplicate transport and orphan IDs are not trusted', () => {
  const S = makeRun('same', 'S'), P = makeRun('same', 'P')
  assert.throws(() => compareArms([P], [S]), /side-mismatch/)
  assert.throws(() => compareArms([S], [{ ...P, version: 'other' }]), /version-mismatch/)
  const wrong = structuredClone(P)
  wrong.events.find(e => e.kind === 'oracle-verdict').taskId = 'other'
  const cmp = compareArms([S], [wrong])
  assert.equal(cmp.P.verifiedCount, 0)
  assert.equal(cmp.P.total, 1)
  assert.equal(cmp.pairing.commonCorrectKeys, 0)
  const m = createMeter({ batchId: 'b', version: 'v', taskId: 't', transportTapAttached: true })
  m.mark('http-end', { role: 'main', requestId: 'missing', transportId: 'ht', responseComplete: true })
  m.physicalSend({ requestId: 'missing', role: 'main' })
  assert.equal(m.summary().mainActualSends, null)
  assert.equal(m.summary().mainCompleteResponses, null)
  const d = createMeter({ batchId: 'b', version: 'v', taskId: 'd' })
  d.mark('model-attempt-start', { requestId: 'x', role: 'main' })
  for (let n = 0; n < 2; n++) d.physicalSend({ transportId: 'same', requestId: 'x', role: 'main' })
  assert.equal(d.summary().mainActualSends, null)
})
