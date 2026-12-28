// Generate offline synthetic redacted sample snapshots for task-3 meter verification.
// All samples carry executionClass='offline-stub' and meta.synthetic=true. NOT real VM/model measurements.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createMeter } from './meter.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const outRoot = process.argv[2] ? path.resolve(process.argv[2]) : path.resolve(here, '../../../.scratch/v0.3.0-fast-control/evidence/15-real-card-20261228/meter/samples')
const batchId = 'synthetic-offline-20261228'
const version = 'bff7c33cbc2b4c9ec2b13863939ba22319e03798'
const session = { id: 'sess-synthetic-01' }

function buildRun(side, pairKey, scenario, cfg) {
  let t = cfg.t0
  const m = createMeter({
    batchId, version, taskId: 'card031-task-common',
    clock: () => t, clockId: cfg.clockId,
    executionClass: 'offline-stub', modelBoundary: 'metered',
    physicalTapAttached: true, transportTapAttached: true,
    meta: { pairKey, side, taskKind: 'explicit-form', scenario, synthetic: true },
  })
  m.mark('user-initiated', { at: (t += (cfg.userDelay || 0)) })
  m.mark('driver-start', { at: (t += 2) })
  m.mark('task-accepted', { at: (t += 3) })
  m.mark('binding-start', { bindingId: 'bind-1' })
  t += 12
  m.mark('binding-end', { bindingId: 'bind-1' })

  // Model attempt 1 (sometimes fails or succeeds directly)
  const r1 = 'mr-' + pairKey + '-' + side + '-1'
  m.mark('model-attempt-start', { requestId: r1, role: 'main', roleBasis: 'explicit-test', sessionId: session.id })
  t += 10
  if (!cfg.skipFirstPhysical) m.physicalSend({ transportId: 'tp-' + pairKey + '-1-' + side, requestId: r1, role: 'main' })
  m.mark('http-start', { transportId: 'http-' + pairKey + '-1-' + side, requestId: r1, role: 'main' })
  t += (cfg.model1Ms || 0)
  m.mark('http-end', { transportId: 'http-' + pairKey + '-1-' + side, requestId: r1, outcome: cfg.firstFails ? 'eof' : 'eof', responseComplete: true, httpStatus: 200, responseBytes: 512 })
  if (cfg.firstFails) {
    m.mark('model-attempt-end', { requestId: r1, outcome: 'failed', chunkCount: 1, finishReasonKind: 'error', logicalComplete: false })
    m.observeSessionEvent(session, { type: 'llm/retry', seq: 1, data: { retryId: 'retry-' + pairKey, turn: 1, step: 1, retry: 1, maxRetries: 2, failure: { message: 'SECRET_ERR_TEXT' } } })
    m.observeSessionEvent(session, { type: 'llm/retry-started', seq: 2, data: { retryId: 'retry-' + pairKey, turn: 1, step: 1, retry: 1 } })
    t += 20
    const r2 = 'mr-' + pairKey + '-' + side + '-2'
    m.mark('model-attempt-start', { requestId: r2, role: 'main', roleBasis: 'explicit-test' })
    m.physicalSend({ transportId: 'tp-' + pairKey + '-2-' + side, requestId: r2, role: 'main' })
    m.mark('http-start', { transportId: 'http-' + pairKey + '-2-' + side, requestId: r2, role: 'main' })
    t += (cfg.model2Ms || 0)
    m.mark('http-end', { transportId: 'http-' + pairKey + '-2-' + side, requestId: r2, outcome: 'eof', responseComplete: true, httpStatus: 200, responseBytes: 768 })
    m.mark('model-attempt-end', { requestId: r2, outcome: 'completed', chunkCount: 3, finishReasonKind: 'stop', logicalComplete: true })
  } else {
    m.mark('model-attempt-end', { requestId: r1, outcome: 'completed', chunkCount: 3, finishReasonKind: 'stop', logicalComplete: true })
  }

  // Overlapping outer tools via session events: tool A [t, t+30], tool B [t+10, t+40] -> union 40 (not 60)
  const tA = t
  m.observeSessionEvent(session, { type: 'tool/call', seq: 10, data: { callId: 'call-A-' + side, name: 'cua_fast_form', arguments: 'SECRET_ARGS_JSON', turn: 1, step: 1 } })
  t += 10
  m.observeSessionEvent(session, { type: 'tool/call', seq: 11, data: { callId: 'call-B-' + side, name: 'cua_write_field', arguments: 'SECRET_ARGS_2', turn: 1, step: 1 } })
  t += 20 // now tA+30: A ends
  m.observeSessionEvent(session, { type: 'tool/result', seq: 12, data: { turn: 1, step: 1, message: { callId: 'call-A-' + side, isError: false, content: [{ type: 'text', text: 'SECRET_TOOL_OUT' }] } } })
  t += 10 // tA+40: B ends
  m.observeSessionEvent(session, { type: 'tool/result', seq: 13, data: { turn: 1, step: 1, message: { callId: 'call-B-' + side, isError: false, content: [] } } })
  // Re-observe exact same session event (dedup at collector level)
  m.observeSessionEvent(session, { type: 'tool/result', seq: 13, data: { turn: 1, step: 1, message: { callId: 'call-B-' + side, isError: false } } })
  void tA

  if (!cfg.skipIndependentReceipt) {
    t += (cfg.receiptExtra || 0)
    m.mark('notification', { basis: 'driver-received' })
    m.mark('notification', { basis: 'independent-oracle' })
  }
  if (cfg.timeout) m.mark('timeout')
  if (cfg.cancelled) m.mark('cancelled')
  if (cfg.hasAnswer !== false) { t += (cfg.answerExtra || 0); m.mark('final-answer') }

  m.mark('cleanup-start', { stage: 'guest' })
  t += 25
  m.mark('cleanup-end', { stage: 'guest', ok: cfg.cleanupOk !== false })
  m.mark('process-release-start', { processRef: 'proc-target' })
  t += 40
  m.mark('process-released', { processRef: 'proc-target' })
  if (cfg.verified !== undefined) m.setOracleVerdict(cfg.verified)

  const snap = m.snapshot()
  if (cfg.injectDuplicateEvent) {
    const ev = snap.events.find((e) => e.kind === 'tool-start')
    snap.events.push(JSON.parse(JSON.stringify(ev))) // exact duplicate eventId+content -> replay dedups
    snap.events.push(JSON.parse(JSON.stringify(ev)))
  }
  return snap
}

const cases = [
  { pairKey: 'pair-01-clean', scenario: 'clean-success', S: { t0: 10000, clockId: 's-clock', userDelay: 0, model1Ms: 40, receiptExtra: 10, answerExtra: 15, verified: true }, P: { t0: 20000, clockId: 'p-clock', userDelay: 0, model1Ms: 28, receiptExtra: 8, answerExtra: 10, verified: true } },
  { pairKey: 'pair-02-retry', scenario: 'retry-overlap-duplicates', S: { t0: 40000, clockId: 's-clock', userDelay: 0, model1Ms: 25, firstFails: true, model2Ms: 35, receiptExtra: 10, answerExtra: 12, verified: true, injectDuplicateEvent: true }, P: { t0: 60000, clockId: 'p-clock', userDelay: 0, model1Ms: 18, firstFails: true, model2Ms: 20, receiptExtra: 8, answerExtra: 9, verified: true } },
  { pairKey: 'pair-03-timeout', scenario: 'S-timeout-in-denominator', S: { t0: 80000, clockId: 's-clock', userDelay: 0, model1Ms: 40, timeout: true, skipIndependentReceipt: true, hasAnswer: false, verified: undefined, answerExtra: 0 }, P: { t0: 100000, clockId: 'p-clock', userDelay: 0, model1Ms: 22, receiptExtra: 5, answerExtra: 8, verified: true } },
  { pairKey: 'pair-04-missing-physical', scenario: 'P-missing-physical-link-keeps-timing', S: { t0: 120000, clockId: 's-clock', userDelay: 0, model1Ms: 30, receiptExtra: 10, answerExtra: 10, verified: true }, P: { t0: 140000, clockId: 'p-clock', userDelay: 0, model1Ms: 20, receiptExtra: 6, answerExtra: 7, verified: true, skipFirstPhysical: true } },
  { pairKey: 'pair-05-cancel', scenario: 'P-cancelled-in-denominator', S: { t0: 160000, clockId: 's-clock', userDelay: 0, model1Ms: 35, receiptExtra: 10, answerExtra: 12, verified: true }, P: { t0: 180000, clockId: 'p-clock', userDelay: 0, model1Ms: 20, cancelled: true, verified: undefined } },
  { pairKey: 'pair-06-no-user-t0', scenario: 'P-missing-user-initiated-driver-only', S: { t0: 200000, clockId: 's-clock', userDelay: 0, model1Ms: 30, receiptExtra: 10, answerExtra: 10, verified: true }, P: { t0: 220000, clockId: 'p-clock', userDelay: 0, model1Ms: 20, receiptExtra: 6, answerExtra: 7, verified: true } },
]

fs.rmSync(outRoot, { recursive: true, force: true })
fs.mkdirSync(path.join(outRoot, 'S'), { recursive: true })
fs.mkdirSync(path.join(outRoot, 'P'), { recursive: true })
const manifest = { batchId, expectedVersion: version, note: 'SYNTHETIC OFFLINE STUB SAMPLES (executionClass=offline-stub). NOT real measurements.', runsS: [], runsP: [] }
for (const c of cases) {
  const s = buildRun('S', c.pairKey, c.scenario, c.S)
  const p = buildRun('P', c.pairKey, c.scenario, c.P)
  if (c.pairKey === 'pair-06-no-user-t0') {
    // Remove user-initiated from P only; driver-start remains
    p.events = p.events.filter((e) => e.kind !== 'user-initiated')
  }
  const sRel = path.relative(outRoot, path.join(outRoot, 'S', c.pairKey + '.json')).split(path.sep).join('/')
  const pRel = path.relative(outRoot, path.join(outRoot, 'P', c.pairKey + '.json')).split(path.sep).join('/')
  fs.writeFileSync(path.join(outRoot, sRel), JSON.stringify(s, null, 2) + '\n')
  fs.writeFileSync(path.join(outRoot, pRel), JSON.stringify(p, null, 2) + '\n')
  manifest.runsS.push(sRel)
  manifest.runsP.push(pRel)
}
fs.writeFileSync(path.join(outRoot, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
console.log('Wrote ' + cases.length + ' synthetic pairs to ' + outRoot)
