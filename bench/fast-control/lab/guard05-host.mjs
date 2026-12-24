// Test-only plugin code. No new tool, server, credential or model. Never shadow the outer tool's result.
import assert from 'node:assert/strict'
import { installFastControlGuard } from '../../../fast-control/guard/service.mjs'
import { guard05Command, stages05, values05 } from './guard05-contract.mjs'

export function installGuard05Request(ctx, nativeBridge, { id, prepare, beforeWrite, save, provenanceKind = 'offline-real-component' }) {
  const command = guard05Command(id)
  const values = values05(id)
  let used = false, owner, state, binding, root, latestRoot
  const guard = installFastControlGuard(ctx, {
    enabled: true, dedicatedCua: true, nativeBridge, provenanceKind,
    transportLabel: 'cua-mcp/guard05',
    async beforeCandidateWrite({ exec, status, index, params }) {
      assert.ok(binding && exec.agent === owner && index < 2 && exec.rootCallId === latestRoot)
      assert.equal(exec.arguments.method, 'setValue')
      assert.equal(params.elementId, binding.elementId)
      assert.equal(params.value, values[index])
      assert.equal(params.snapshotId, state.snapshotId)
      assert.equal(status.baselineForegroundRoot, binding.foreground)
      assert.deepEqual(status.events.map(e => e.kind), stages05.slice(0, 1 + index * 3))
      await beforeWrite({ index, state, params, status })
    },
  })
  ctx.on('tools/result', (exec, result) => {
    if (!owner || exec.agent !== owner || exec.name !== 'cua' || exec.arguments?.method !== 'getState') return
    state = result.isError ? null : result.value
    latestRoot = exec.rootCallId
  })
  ctx.on('tools/execute', async (exec, next) => {
    if (exec.name !== 'cua_run_code' || exec.arguments?.code !== command.code) return next()
    assert.equal(used, false, 'Guard05 request already consumed')
    used = true
    assert.equal(exec.arguments.description, command.description)
    assert.match(exec.callId, /^cua-mcp-[1-9][0-9]*$/)
    owner = exec.agent
    root = exec.callId
    try {
      // First finish the authorized observation. The persistent program is now idle; the outer
      // maintenance scope, original Agent, initiator and caller's cancellation signal are still live.
      const result = await next()
      if (result.isError) return result
      exec.signal.throwIfAborted()
      assert.ok(state && latestRoot === root && state.truncated === false && state.hasUnreadableElements === false && state.snapshotId)
      binding = prepare(state)
      const report = await guard.runTwoStep({
        agent: owner, signal: exec.signal, taskId: 'guard05-' + id, optIn: { enabled: true, source: 'explicit-task-optin' },
        appHandle: state.appHandle, windowId: state.windowId, busyRetry: { maxRetries: 0 },
        steps: values.map(value => ({ method: 'setValue', params: { elementId: binding.elementId, value } })),
      })
      save(report)
      assert.equal(report.outcome, 'verified-completed', report.stopReason || 'Guard05 incomplete')
      return result
    } finally { owner = state = binding = undefined }
  })
}
