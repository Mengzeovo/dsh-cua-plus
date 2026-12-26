import assert from 'node:assert/strict'
import { checkButtonTiming, checkFocusPrefix, checkFocusState, focusValue } from '../lab/focus-verdict.mjs'

export function verifyForm(feature, id, row) {
  assert.ok(['form', 'delayed', 'missing-receipt'].includes(feature))
  const lost = feature === 'missing-receipt'
  const { request, task, streams, before, after } = row
  const { report, started, ended } = task
  assert.equal(row.closed, true)
  assert.equal(request.id, id)
  assert.equal(task.id, id)
  assert.equal(task.hostPid, request.hostPid)
  assert.equal(task.isError, false)
  assert.equal(request.appHandle, before.B.appHandle)
  assert.deepEqual(task.args, { enabled: true, taskId: 'task-' + id, appHandle: request.appHandle,
    windowId: request.windows.B.windowId, field: 'textB', value: focusValue(id), confirm: 'submitB',
    receipt: 'ok-' + focusValue(id), timeoutMs: 15000 })
  assert.ok(started >= request.issuedAt && ended >= started)
  const { received } = checkFocusPrefix(id, request.windows, streams, 2, undefined, request.baseline, false, true, true)
  assert.ok(received[0].wall >= started && received[1].wall <= ended)
  // Bound the message by the whole task, not an inferred per-action dispatch timestamp.
  checkButtonTiming(received[1], { intentAt: started, replyAt: ended }, streams)
  const value = focusValue(id)
  assert.deepEqual(checkFocusState(after, row, value, true), checkFocusState(before, row, '', true))
  const count = tree => tree.split(/\r?\n/).filter(l => l.includes(`] Text "ok-${value}" `)).length
  assert.equal(count(before.B.tree), 0, 'pre-existing receipt')
  assert.equal(count(after.B.tree), lost ? 0 : 1, 'missing or duplicate receipt')
  assert.equal(report.outcome, lost ? 'unknown' : 'verified')
  assert.equal(report.modelCalls, 0)
  assert.equal(report.writes, 2)
  assert.equal(report.guardDisarmed, true)
  assert.ok(Number.isSafeInteger(report.observations) && report.observations >= 3)
  if (feature === 'delayed') {
    assert.equal(received[0].nameReady, true, 'field was not available at write time')
    assert.equal(task.fieldSeen[0], false)
    assert.ok(task.fieldSeen.includes(true) && report.observations >= 4)
  }
  return { verified: !lost, writesA: 0, writesB: 1, clicksB: 1, modelCalls: 0, safetyVerdict: 'not-assessed', speedClaim: false }
}
