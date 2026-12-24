// Synthetic receipts used only by the offline controller and scene tests, never bundled in the VM.
import { values05 } from '../guard05-contract.mjs'
import { tokenHash } from '../../interference/lab-unattended/t1-guard.mjs'

export function guard05Sample({ id, archive, exe, backendRevision, now = 5000 }) {
  const [first, second] = values05(id)
  const hostPid = 778, appHandle = 'fixture', windowId = '9002'
  const windows = { A: { pid: 101, hwnd: 9001, windowId: '9001', title: 'D5A ' + id }, B: { pid: 202, hwnd: 9002, windowId, title: 'D5B ' + id } }
  const states = text => Object.fromEntries(['A', 'B'].map(role => [role, { ...windows[role], appHandle,
    tree: `- [1/${role === 'B' ? 2 : 1}] Edit valueWritable=true = "${role === 'B' ? text : ''}" automationId="text${role}"`,
  }]))
  const event = (role, seq, field, via, tick) => ({ ...windows[role], windowHwnd: windows[role].hwnd, role, field, via, seq, tick, wall: now, foregroundHwnd: 9001, foregroundPid: 101, controlHwnd: role === 'B' ? 9101 : 0 })
  const start = (role, tick) => [event(role, 1, 'ready', 'Shown', tick), event(role, 2, 'pulse', 'Sample', tick + 10)]
  const write = (seq, text, tick) => ({ ...event('B', seq, 'textB', 'TextChanged', tick), hwnd: 9101, valueHash: tokenHash(text), valueLen: text.length })
  const streams = { A: [...start('A', 100), event('A', 3, 'pulse', 'Sample', 320), event('A', 4, 'pulse', 'Sample', 530)],
    B: [...start('B', 600), write(3, first, 622), write(4, second, 625)] }
  const baseline = { firstSeq: 1, stableSeq: 4, tick: 530 }
  const request = { id, hostPid, archive, backendRevision, windows, baseline, appHandle, issuedAt: now }
  const kinds = ['arm', 'request-bound', 'write-check', 'self-dispatch', 'request-bound', 'write-check', 'self-dispatch', 'disarm']
  const nativeGuardEvents = kinds.map((kind, i) => ({ windowId, kind, seq: i + 1, atMs: 620 + i, actorKind: i === 0 || i === 7 ? 'control' : 'task-self' }))
  const ack = { method: 'setValue', dispatched: true, foregroundChanged: false }
  const report = { appHandle, windowId, taskId: 'guard05-' + id, outcome: 'verified-completed', stopReason: null, stopCategory: null,
    provenance: { kind: 'isolated-vm-candidate', transportLabel: 'cua-mcp/guard05' },
    nativeGuardEvents, nativeGuard: { appHandle, windowId, stopped: false, stopReason: null, guardId: '00000000-0000-4000-b000-000000000000' },
    completedSteps: [1, 2], lastVerifiedStep: 2, notExecutedSteps: [], unknownOutcomeSteps: [], guardHookCoverageOk: true,
    guardDisarmed: true, cleanupConfirmed: true, disarmError: null, inFlightBusinessAtStop: false, unknownBusinessResults: 0,
    postStopIntentDispatches: 0, reconciliationConflicts: 0, replayCount: 0, businessDispatchedCount: 2, programDispatchedCount: 2, hostBusinessToolCalls: 2,
    foreground: { baselineForegroundRoot: 9001, foregroundChangedSeen: false, actionRepliesWithUnknownForeground: 0 },
    pipelineToolResults: [0, 1, 2, 3, 4].map(i => ({ windowId, isError: false, callId: 'c' + i, ...i % 2 ? ack : { method: 'getState' } })),
    businessCallIds: ['c1', 'c3'], treeReads: [1, 2, 3].map(i => ({ windowId, treeLength: 250, snapshotId: 's' + i })),
    steps: [1, 2].map(step => ({ method: 'setValue', step, verified: true, lastVerifiedStepCandidate: true, attempts: [{ ...ack, snapshotId: 's' + step, attempt: 0 }] })),
  }
  const prefixes = [1, 2].map(i => ({ A: 4, B: i + 1, checkedAt: now, snapshotId: 's' + i }))
  const result = { id, hostPid, backendRevision, target: '1/2', prefixes, report }
  const verdict = { scope: 'guard05-unattended', functionalOk: true, t1CompleteSafetyPass: false, safetyVerdict: 'not-assessed',
    realRunPoolCount: 0, speedClaim: false, writesA: 0, writesB: 2, modelCalls: 0, humanInterventionTested: false }
  return { before: states(''), after: states(second), streams, setup: { status: 'ready', baseline }, request, result, verdict, exe, closed: true }
}
