import { isDeepStrictEqual } from 'node:util'
import { createMeter } from '../../end-to-end031/meter.mjs'

// The caller is the isolated, non-model driver. Its clock never substitutes for the user or target clock.
export function captureCard({ ctx, agent, launch, probe, pins, measurement }) {
  const { side, batchId, revision } = pins
  const { taskId, scenario } = launch
  const meter = createMeter({ batchId, version: revision, taskId, executionClass: measurement,
    modelBoundary: 'observed-zero', meta: { side, pairKey: scenario, taskKind: 'card031', scenario } })
  meter.mark('driver-start')
  let outer, notification, handoff
  const pending = new Map()
  const offGuard = ctx.tools.guard(call => {
    if (!outer || call.agent !== agent || call.callId === outer.id) return
    if (call.name === 'cua_run_code') {
      const fields = { programId: call.callId, parentToolCallId: outer.id }
      pending.set(call, { kind: 'program-end', fields })
      meter.mark('program-start', fields)
    } else if (call.name === 'cua' && !outer.binding) {
      const fields = { actionId: call.callId, actionType: call.arguments.method, toolCallId: outer.id }
      pending.set(call, { kind: 'action-end', fields })
      meter.mark('action-start', fields)
    }
  })
  let offResult
  try {
    offResult = ctx.on('tools/result', (call, result) => {
      if (!outer || call.agent !== agent) return
      if (call.callId === outer.id) {
        outer.isError = result.isError
        if (result.value?.outcome === 'handoff') handoff = outer.id
      }
      const entry = pending.get(call)
      if (entry) {
        pending.delete(call)
        meter.mark(entry.kind, { ...entry.fields, ok: result.isError === false })
      }
    })
  } catch (error) { offGuard(); throw error }
  return {
    call(id, name, binding) {
      outer = { id, binding }
      if (binding) meter.mark('binding-start', { bindingId: id })
      meter.mark('tool-start', { toolCallId: id, toolName: name, basis: 'driver' })
      return () => {
        meter.mark('tool-end', { toolCallId: id, isError: outer.isError, basis: 'driver' })
        if (binding) meter.mark('binding-end', { bindingId: id })
        outer = undefined
      }
    },
    observe(frame) {
      // Read the independent, auto-flushed event file once the UI shows a new receipt.
      // Publish its arrival only if the exact prefix survives the closed-file oracle.
      if (notification || frame.writes !== 4 || frame.receipt !== `OK-R031-${taskId}`) return
      try {
        const lines = probe.read()
        const at = meter.now()
        const rows = lines.split(/\r?\n/)
        if (rows.length === 8 && rows.pop() === '') notification = { at, rows: rows.map(line => JSON.parse(line)) }
      } catch { /* unavailable timestamp, never accept a UI reading instead */ }
    },
    cleaning() { meter.mark('cleanup-start', { stage: 'target' }) },
    finish(report, signal) {
      for (const stop of [offResult, offGuard]) {
        try { stop() } catch {
          report.reason ??= 'CAPTURE_DISPOSE_FAILED'
          report.verified = false
          report.cleanup.verified = false
        }
      }
      if (handoff) meter.mark('handoff', { toolCallId: handoff })
      if (report.cleanup.at !== undefined) meter.mark('cleanup-end', { stage: 'target', ok: report.cleanup.verified })
      if (report.verified && notification && isDeepStrictEqual(report.events.slice(0, -1), notification.rows)) {
        meter.mark('notification', { basis: 'driver-received', at: notification.at })
      }
      if (signal.aborted) meter.mark(signal.reason?.name === 'TimeoutError' ? 'timeout' : 'cancelled')
      meter.setOracleVerdict(report.verified)
      meter.mark('run-end', { outcome: report.verified ? 'verified' : 'failed' })
      report.timeline = meter.snapshot()
    },
  }
}
