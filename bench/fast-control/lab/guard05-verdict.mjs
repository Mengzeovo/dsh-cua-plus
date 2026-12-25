// One verifier for the guest, controller and read-only replay. Never equate a hook timestamp with dispatch.
import assert from 'node:assert/strict'
import { win32 } from 'node:path'
import { readNodeValue } from '../../../fast-control/guard/policy.mjs'
import { checkProvider } from '../../rc4/host/guard.mjs'
import { plusExe, plusPatch } from '../../rc4/host/plus.mjs'
import { checkPrefix05, stages05, values05 } from './guard05-contract.mjs'

export function checkObservations05(states, windows, expected, shellWitness = false) {
  const ids = {}
  for (const role of ['A', 'B']) {
    const st = states[role], w = windows[role]
    assert.ok(st.windowId === w.windowId && st.title === w.title && st.appHandle)
    const lines = st.tree.split(/\r?\n/).filter(l => l.includes(` automationId="text${role}"`))
    assert.equal(lines.length, 1)
    // Only the passive witness can be a multiline WinForms Document. Never a write target.
    const passive = shellWitness && role === 'A'
    const document = passive && /^\s*- \[(42\/[1-9]\d*)\] Document valueWritable=unknown selectionWritable=true "用户文本A" = "" automationId="textA" /.exec(lines[0])
    const id = document ? document[1] : /^\s*- \[([0-9/]+)\] Edit /.exec(lines[0])?.[1]
    assert.ok(id, 'unexpected fixture text control type for ' + role)
    if (document) assert.deepEqual(readNodeValue(st.tree, id), { ok: true, writable: false, value: '' })
    ids[role] = id
    if (role === 'B') assert.deepEqual(readNodeValue(st.tree, id), { ok: true, writable: true, value: expected })
  }
  return ids
}

export function checkSeparateProcesses(provider, windows) {
  const pids = [provider.host.pid, provider.server.pid, windows.A.pid, windows.B.pid]
  assert.ok(pids.every(p => Number.isSafeInteger(p) && p > 0) && new Set(pids).size === 4, 'expected separate host, helper, A and B processes')
}

export function checkPairProvider(g, mode, row) {
  const { build, provider, samples } = g
  if (mode.buttonMessage) checkSeparateProcesses(provider, row.request.windows)
  const exe = win32.join(g.scratch, 'bench/tmp/bin/dsh-cua-fixture03.exe')
  assert.equal(row.exe, exe)
  assert.deepEqual(g.launch.allowed, [exe])
  assert.deepEqual(g.grants, ['accept'])
  assert.equal(build.driverRevision, g.revision)
  assert.equal(build.backendRevision, mode.backendRevision)
  for (const [k, file] of [['exe', plusExe], ['js', 'lib/windows.js'], ['patch', plusPatch]]) {
    assert.match(build[k], /^[a-f0-9]{64}$/)
    assert.equal(build.files[file], build[k])
  }
  const protocol = build.files['native/bin/win-x64/CuaProtocol.dll']
  assert.match(protocol, /^[a-f0-9]{64}$/)
  const pair = Object.values(row.request.windows).map(w => ({ ProcessId: w.pid, ExecutablePath: exe })).sort((a, b) => a.ProcessId - b.ProcessId)
  assert.ok(pair.length === 2 && samples.length >= (mode.preparedA || mode.shellWitness ? 4 : 3))
  assert.equal(provider.host.patchMatched, true)
  assert.ok(provider.host.pid > 0 && provider.host.start && provider.host.profile && provider.host.patch)
  for (const [i, p] of samples.entries()) {
    const helper = win32.join(g.scratch, 'plus', plusExe)
    assert.deepEqual(checkProvider(p, helper, win32.join(g.scratch, 'plus', plusPatch)), provider.server)
    assert.equal(p.protocol, protocol, 'candidate protocol identity changed')
    assert.deepEqual(p.foreign, [])
    assert.deepEqual(p.hosts.filter(h => h.profile), [provider.host])
    assert.ok(p.hosts.every(h => h.path === g.launch.dshExe && (!h.patch || h.patchMatched)))
    const expected = (mode.preparedA || mode.shellWitness) && i === 1 ? pair.filter(f => f.ProcessId === row.request.windows.A.pid)
      : i && i < samples.length - 1 ? pair : []
    assert.deepEqual([...p.fixtures].sort((a, b) => a.ProcessId - b.ProcessId), expected)
  }
}

export function checkGuard05Run(g, mode) {
  const { id, guard05: row } = g
  assert.match(id, /^rc4-[0-9a-f]{8}-[0-9a-f]{4}$/)
  assert.ok(mode.v030Guard05 && g.feature === 'v030-guard05' && !g.t1 && !g.native && row.closed === true)
  checkPairProvider(g, mode, row)
  const { build } = g
  assert.match(build.inputs['upstream/computer-use/cua-windows/native/protocol/BatchGuardAdmission.cs'], /^[a-f0-9]{64}$/)
  for (const file of ['build-guard05', 'guard05-host', 'guard05-contract', 'guard05-vm'])
    assert.match(build.inputs['bench/fast-control/lab/' + file + '.mjs'], /^[a-f0-9]{64}$/)
  const { request, result, streams, before, after } = row
  const { windows } = request, { A, B } = windows
  const { report: r, prefixes } = result
  assert.equal(request.archive, g.archive)
  for (const side of [request, result]) {
    assert.equal(side.id, id)
    assert.equal(side.backendRevision, mode.backendRevision)
    assert.equal(side.hostPid, g.provider.host.pid)
  }
  const targets = checkObservations05(before, windows, '')
  assert.deepEqual(checkObservations05(after, windows, values05(id)[1]), targets)
  assert.equal(result.target, targets.B)
  assert.equal(before.A.appHandle, after.A.appHandle)
  assert.equal(before.B.appHandle, after.B.appHandle)
  assert.equal(before.B.appHandle, request.appHandle)
  assert.deepEqual(row.setup, { status: 'ready', baseline: request.baseline })
  const writes = checkPrefix05(id, windows, streams, 2, undefined, request.baseline)
  assert.equal(r.taskId, 'guard05-' + id)
  assert.equal(r.provenance.kind, 'isolated-vm-candidate')
  assert.equal(r.provenance.transportLabel, 'cua-mcp/guard05')
  assert.equal(r.outcome, 'verified-completed')
  assert.deepEqual(r.completedSteps, [1, 2])
  assert.deepEqual(r.notExecutedSteps, [])
  assert.deepEqual(r.unknownOutcomeSteps, [])
  assert.ok(r.guardDisarmed === true && r.guardHookCoverageOk === true && r.cleanupConfirmed === true && r.disarmError === null)
  assert.ok(r.lastVerifiedStep === 2 && r.stopReason === null && r.stopCategory === null && r.inFlightBusinessAtStop === false)
  for (const k of ['unknownBusinessResults', 'postStopIntentDispatches', 'reconciliationConflicts', 'replayCount']) assert.equal(r[k], 0)
  for (const k of ['businessDispatchedCount', 'programDispatchedCount', 'hostBusinessToolCalls']) assert.equal(r[k], 2)
  assert.ok(r.foreground.baselineForegroundRoot === A.hwnd && r.foreground.foregroundChangedSeen === false && r.foreground.actionRepliesWithUnknownForeground === 0)
  for (const binding of [r, r.nativeGuard]) {
    assert.equal(binding.windowId, B.windowId)
    assert.equal(binding.appHandle, request.appHandle)
  }
  assert.match(r.nativeGuard.guardId, /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i)
  assert.ok(r.nativeGuard.stopped === false && r.nativeGuard.stopReason === null)
  const events = r.nativeGuardEvents
  assert.deepEqual(events.map(e => e.kind), stages05)
  for (const [i, e] of events.entries()) {
    assert.equal(e.seq, i + 1)
    assert.equal(e.windowId, B.windowId)
    assert.equal(e.actorKind, i === 0 || i === 7 ? 'control' : 'task-self')
    assert.ok(Number.isSafeInteger(e.atMs) && (!i || events[i - 1].atMs <= e.atMs) && e.dispatchAt == null)
  }
  assert.deepEqual(r.pipelineToolResults.map(p => p.method), ['getState', 'setValue', 'getState', 'setValue', 'getState'])
  assert.ok(r.pipelineToolResults.every(p => p.isError === false && p.windowId === B.windowId))
  assert.equal(new Set(r.businessCallIds).size, 2)
  assert.equal(r.businessCallIds.length, 2)
  assert.ok(prefixes.length === 2 && r.steps.length === 2 && r.treeReads.length === 3)
  assert.ok(r.treeReads.every(t => t.windowId === B.windowId && t.snapshotId && t.treeLength > 0))
  for (const [i, step] of r.steps.entries()) {
    assert.ok(step.step === i + 1 && step.method === 'setValue' && step.verified === true && step.lastVerifiedStepCandidate === true && step.attempts.length === 1)
    const attempt = step.attempts[0], pipe = r.pipelineToolResults[2 * i + 1], prefix = prefixes[i]
    assert.ok(pipe.callId && pipe.callId === r.businessCallIds[i])
    for (const ack of [attempt, pipe]) assert.ok(ack.dispatched === true && ack.foregroundChanged === false && ack.dispatchAt == null)
    assert.ok(attempt.method === 'setValue' && attempt.attempt === 0 && attempt.snapshotId === prefix.snapshotId && attempt.snapshotId === r.treeReads[i].snapshotId)
    assert.ok(Number.isSafeInteger(prefix.checkedAt) && prefix.checkedAt >= request.issuedAt && prefix.checkedAt - request.issuedAt < 30000)
    for (const role of ['A', 'B']) assert.ok(Number.isSafeInteger(prefix[role]) && prefix[role] <= streams[role].length && (!i || prefix[role] >= prefixes[0][role]))
    checkPrefix05(id, windows, { A: streams.A.slice(0, prefix.A), B: streams.B.slice(0, prefix.B) }, i, prefix.checkedAt, request.baseline)
    // Both tick fields come from GetTickCount64 on this guest; neither is a dispatch timestamp.
    assert.ok(writes[i].tick >= events[2 + i * 3].atMs && writes[i].tick <= events[4 + i * 3].atMs)
  }
  return { scope: 'guard05-unattended', functionalOk: true, t1CompleteSafetyPass: false, safetyVerdict: 'not-assessed',
    realRunPoolCount: 0, speedClaim: false, writesA: 0, writesB: 2, modelCalls: 0, humanInterventionTested: false }
}
