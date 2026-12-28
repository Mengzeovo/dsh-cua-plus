import test from 'node:test'
import assert from 'node:assert/strict'
import { unionIntervals, replayMeter } from './replay.mjs'

const SHA = '0123456789abcdef0123456789abcdef01234567'
let seqCounter = 0
function reset() { seqCounter = 0 }
function ev(at, kind, fields = {}) {
  seqCounter += 1
  return { eventId: 'e' + seqCounter, seq: seqCounter, at, kind, ...fields }
}
function recording(events, extra = {}) {
  return {
    schemaVersion: 'end-to-end031/v1',
    clockId: 'clock-test',
    batchId: 'b1',
    version: SHA,
    taskId: 'task-1',
    executionClass: 'real-model',
    modelBoundary: 'metered',
    modelTapAttached: true,
    transportTapAttached: true,
    physicalTapAttached: true,
    meta: { pairKey: 'pair-a', side: 'P' },
    events,
    ...extra,
  }
}

test('unionIntervals merges overlaps and never reports open intervals as zero', () => {
  assert.deepEqual(unionIntervals([[10, 20], [15, 30], { start: 40, end: 50 }]), {
    ms: 30, closedLowerBoundMs: 30, openIntervals: 0, closedIntervals: 2, complete: true,
  })
  const open = unionIntervals([[10, 20], { start: 25, end: null }])
  assert.equal(open.ms, null)
  assert.equal(open.closedLowerBoundMs, 10)
  assert.equal(open.openIntervals, 1)
  assert.equal(open.complete, false)
  assert.throws(() => unionIntervals([[20, 10]]), /negative/)
})

test('replayMeter computes user/driver clocks, unions, physical sends, retries and cleanup tail', () => {
  reset()
  const events = [
    ev(100, 'user-initiated'),
    ev(105, 'driver-start'),
    ev(120, 'model-attempt-start', { requestId: 'm1', role: 'main' }),
    ev(180, 'model-attempt-start', { requestId: 'a1', role: 'aux' }),
    ev(200, 'model-attempt-end', { requestId: 'm1', outcome: 'completed', chunkCount: 12, finishReasonKind: 'tool-calls' }),
    ev(230, 'model-attempt-end', { requestId: 'a1', outcome: 'completed', chunkCount: 3, finishReasonKind: 'stop' }),
    ev(195, 'http-start', { transportId: 'h1', requestId: 'm1' }),
    ev(210, 'physical-send', { transportId: 'h1', requestId: 'm1' }),
    ev(230, 'http-end', { transportId: 'h1', responseComplete: true, httpStatus: 200 }),
    ev(185, 'http-start', { transportId: 'h2', requestId: 'a1' }),
    ev(190, 'physical-send', { transportId: 'h2', requestId: 'a1' }),
    ev(225, 'http-end', { transportId: 'h2', responseComplete: true, httpStatus: 200 }),
    ev(150, 'retry-scheduled', { retryId: 'r1' }),
    ev(175, 'retry-started', { retryId: 'r1' }),
    ev(240, 'notification', { basis: 'independent-oracle' }),
    ev(250, 'notification', { basis: 'driver-received' }),
    ev(160, 'tool-start', { toolCallId: 't1', toolName: 'cua_fast_form' }),
    ev(170, 'tool-start', { toolCallId: 't2', toolName: 'cua_fast_form' }),
    ev(210, 'tool-end', { toolCallId: 't1' }),
    ev(190, 'tool-end', { toolCallId: 't2', isError: true }),
    ev(180, 'action', { actionType: 'write', durationMs: 5 }),
    ev(185, 'action', { actionType: 'confirm', durationMs: 4 }),
    ev(235, 'handoff', { reasonCode: 'NEED_CONFIRM' }),
    ev(290, 'cleanup-start', { stage: 'guard' }),
    ev(340, 'cleanup-end', { stage: 'guard', ok: true }),
    ev(300, 'final-answer', { requestId: 'm1' }),
    ev(305, 'process-release-start', { processRef: 'vm-1' }),
    ev(380, 'process-released', { processRef: 'vm-1' }),
    ev(385, 'oracle-verdict', { verified: true }),
  ]
  const summary = replayMeter(recording(events))
  assert.equal(summary.verified, true)
  assert.equal(summary.outcome, 'verified')
  assert.equal(summary.t0Basis, 'user-initiated')
  assert.equal(summary.userToNotificationMs, 150)
  assert.equal(summary.notificationBasis, 'driver-received')
  assert.equal(summary.userToReceiptMs, 140)
  assert.equal(summary.userToIndependentReceiptMs, 140)
  assert.equal(summary.receiptBasis, 'independent-oracle')
  assert.equal(summary.userToFinalAnswerMs, 200)
  assert.equal(summary.driverToFinalAnswerMs, 195)
  // main logical [120,200] = 80, aux logical [180,230] = 50 -> union [120,230] = 110, not 130
  assert.equal(summary.modelBusyUnionMs, 110)
  assert.equal(summary.model.intervalUnion.byRole.main.ms, 80)
  assert.equal(summary.model.intervalUnion.byRole.aux.ms, 50)
  assert.equal(summary.toolUnionMs, 50) // [160,210] 50 covering [170,190]
  assert.equal(summary.atomicActionUnionMs, 9) // [175,180] and [181,185]
  assert.deepEqual(summary.atomicActions, { count: 2, byType: { confirm: 1, write: 1 } })
  assert.equal(summary.tools.started, 2)
  assert.equal(summary.tools.isError, 1)
  assert.equal(summary.handoffCount, 1)
  assert.equal(summary.retriesScheduled, 1)
  assert.equal(summary.retriesStarted, 1)
  assert.equal(summary.mainActualSends, 1)
  assert.equal(summary.auxActualSends, 1)
  assert.equal(summary.mainCompleteResponses, 1)
  assert.equal(summary.auxCompleteResponses, 1)
  assert.equal(summary.mainLogicalRequests, 1)
  assert.equal(summary.auxLogicalRequests, 1)
  assert.equal(summary.cleanupMs, 50)
  assert.equal(summary.processReleaseMs, 75)
  assert.equal(summary.cleanup.endAfterAnswerMs, 80) // max(340 cleanup end, 380 release) - 300 answer
  assert.equal(summary.cleanup.complete, true)
  assert.equal(summary.processes.released, 1)
  assert.equal(summary.validation.ok, true)
})

test('driver-start never impersonates user-initiated; notification alone is not target receipt', () => {
  reset()
  const summary = replayMeter(recording([
    ev(1000, 'driver-start'),
    ev(1040, 'notification', { basis: 'driver-received' }),
    ev(1080, 'final-answer'),
  ]))
  assert.equal(summary.t0Basis, 'driver-start')
  assert.equal(summary.userToNotificationMs, null)
  assert.equal(summary.userToFinalAnswerMs, null)
  assert.equal(summary.userToReceiptMs, null)
  assert.equal(summary.driverToNotificationMs, 40)
  assert.equal(summary.driverToFinalAnswerMs, 80)
  assert.equal(summary.notificationBasis, 'driver-received')
  assert.equal(summary.receiptBasis, 'missing')
})

test('missing physical/transport coverage reports null actual counts while preserving observed counts', () => {
  reset()
  const events = [
    ev(0, 'user-initiated'),
    ev(10, 'model-attempt-start', { requestId: 'm1', role: 'main' }),
    ev(20, 'http-start', { transportId: 'h1', requestId: 'm1' }),
    ev(30, 'http-end', { transportId: 'h1', responseComplete: true, httpStatus: 200 }),
    ev(40, 'model-attempt-end', { requestId: 'm1', outcome: 'completed', chunkCount: 2, finishReasonKind: 'stop' }),
  ]
  const summary = replayMeter(recording(events, { physicalTapAttached: false }))
  assert.equal(summary.mainActualSends, null)
  assert.equal(summary.mainCompleteResponses, 1)
  assert.equal(summary.model.byRole.main.observedPhysicalSends, 0)
  assert.equal(summary.model.byRole.main.httpAttempts, 1)
  assert.equal(summary.model.byRole.main.logicalRequests, 1)
  assert.equal(summary.model.transportCoverage, 'correlated')
  assert.equal(summary.model.physicalCoverage, 'hook-not-attached')
})

test('duplicates, shuffled arrival, conflicting ids, negative intervals and cross-clock events are handled honestly', () => {
  reset()
  const base = [
    ev(100, 'user-initiated'),
    ev(110, 'tool-start', { toolCallId: 't1' }),
    ev(150, 'tool-end', { toolCallId: 't1' }),
  ]
  const dup = { ...base[1] }
  const ordered = replayMeter(recording(base))
  const shuffled = replayMeter(recording([base[2], dup, base[0], base[1]]))
  assert.deepEqual({ ...shuffled, duplicatesIgnored: 0 }, ordered)
  assert.equal(shuffled.duplicatesIgnored, 1)

  const conflict = replayMeter(recording([...base, { ...base[1], at: 111 }]))
  assert.equal(conflict.validation.ok, false)
  assert.ok(conflict.validation.issues.some(i => i.code === 'event-id-conflict'))

  reset()
  const neg = replayMeter(recording([ev(100, 'tool-start', { toolCallId: 't1' }), ev(50, 'tool-end', { toolCallId: 't1' })]))
  assert.equal(neg.toolUnionMs, null)
  assert.ok(neg.validation.issues.some(i => i.code === 'negative-interval'))

  reset()
  const mixed = replayMeter(recording([...base, ev(120, 'user-initiated', { clockId: 'other-clock', at: 999999 })]))
  assert.equal(mixed.userToNotificationMs, null)
  assert.ok(mixed.validation.issues.some(i => i.code === 'cross-clock-event'))

  reset()
  const noUser = replayMeter(recording(base.slice(1)))
  assert.equal(noUser.t0Basis, null)
})

test('zero-model boundary yields exact zero and detects contamination without fabricating success', () => {
  reset()
  const clean = replayMeter(recording([ev(10, 'user-initiated')], {
    modelBoundary: 'observed-zero', modelTapAttached: false, transportTapAttached: false, physicalTapAttached: false,
  }))
  assert.equal(clean.mainActualSends, 0)
  assert.equal(clean.mainCompleteResponses, 0)
  assert.equal(clean.auxActualSends, 0)
  assert.equal(clean.zeroModelBasis, 'caller-declared-boundary')
  assert.equal(clean.boundaryViolated, false)

  const dirty = replayMeter(recording([
    ev(10, 'user-initiated'),
    ev(20, 'model-attempt-start', { requestId: 'm1', role: 'main' }),
  ], { modelBoundary: 'observed-zero' }))
  assert.equal(dirty.boundaryViolated, true)
  assert.equal(dirty.mainActualSends, null)
})

test('a receipt or answer before user initiation invalidates a self-reported success', () => {
  reset()
  const summary = replayMeter(recording([
    ev(5, 'notification', { basis: 'independent-oracle' }), ev(6, 'final-answer'),
    ev(10, 'user-initiated'), ev(11, 'oracle-verdict', { verified: true }),
  ]))
  assert.equal(summary.userToIndependentReceiptMs, null)
  assert.equal(summary.userToFinalAnswerMs, null)
  assert.equal(summary.validation.ok, false)
  assert.equal(summary.verified, null)
  assert.equal(summary.outcome, 'unknown')
  assert.ok(summary.validation.issues.some(i => i.code === 'negative-latency' && i.label === 'user-to-answer'))
})
