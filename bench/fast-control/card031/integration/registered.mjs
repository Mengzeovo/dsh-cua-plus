// Real installed registry, pipeline and object bridge. The last hop, desktop and identities are fixtures.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'
import { installFastForm } from '../../../../fast-control/forms/plugin.mjs'
import { hostVersion, openHost } from '../../forms-host/harness.mjs'
import { replayMeter } from '../../end-to-end031/replay.mjs'
import { doctor, virtualCard } from './fixture.mjs'
import { runCard } from '../driver/session.mjs'

const [batchId, revision, side, scenario, fault = null] = process.argv.slice(2)
async function trial(side, scenario, fault) {
  const { pins, memory, card, caps, probe, launch, receive, appId, live, done } =
    virtualCard(side, scenario, randomUUID(), revision)
  const controller = new AbortController()
  const host = await openHost(true)
  const { root: ctx, agent, registry, bindCua } = host
  const window = { windowId: card.windowId, title: live.card.title, isOnScreen: true,
    onCurrentSpace: null, appName: 'Card031', bounds: { x: 1, y: 2, width: 480, height: 360 } }
  const { defineTool } = await host.load('dsh-tools')
  const bridge = pathToFileURL(join(process.env.DSH_INSTALL_DIR, '../dsh-cua/lib/bridge.js')).href
  const methods = []
  const confirmationFault = ['invoke-foreground', 'invoke-absent', 'invoke-invalid', 'after-idle'].includes(fault)
  let released, report
  try {
    ctx.ptcRuntime.registerEnvironmentInitializer(
      `globalThis.cua = (await import(${JSON.stringify(bridge)})).connectCua(() => tools.cua);`)
    registry.register(defineTool({ name: 'cua', description: 'Only in-memory operations',
      parameters: { method: { type: 'string' }, params: { type: 'object', additionalProperties: true } },
      output: { schema: { type: 'json' }, render: (_, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      execute({ method, params }) {
        methods.push(method)
        if (method === 'getCapabilities') return { ...caps, permissions: { accessibility: true, screenRecording: true },
          appLevelAccessibility: false, keyboard: ['window'], coordinateSpace: 'screenshot-pixels', browser: false }
        if (method === 'listApps') return [{ id: appId, identity: null, name: 'Card031', isRunning: true, pid: card.pid }]
        if (method === 'getApp') return { appHandle: card.appHandle, running: true, name: 'Card031' }
        if (method === 'listWindows') return [window]
        assert.ok(['getState', 'setValue', 'invoke'].includes(method))
        const value = receive(method, params)
        if (method === 'getState') value.windows = [window]
        if (fault === 'invoke-foreground' && method === 'invoke') value.foregroundChanged = true
        if (fault === 'invoke-absent' && method === 'invoke') delete value.foregroundChanged
        if (fault === 'invoke-invalid' && method === 'invoke') value.foregroundChanged = 'PRIVATE_FLAG'
        if (fault === 'cancel' && method === 'setValue') controller.abort()
        return value
      },
    }))
    if (side === 'P') installFastForm(ctx, memory.bridge, bindCua)
    if (fault === 'revoked') ctx.tools.guard(call => {
      if (call.name === 'cua' && call.arguments.method === 'setValue') return { reason: 'revoked' }
    })
    if (fault === 'version') live.dsh = '0.3.0-rc.2'
    if (fault === 'mixed') live.helpers[0].path = 'C:/Other/provider.exe'
    if (fault === 'window') window.windowId = '777'
    if (fault === 'cleanup') probe.close = () => { throw new Error('No exit') }
    if (confirmationFault) {
      let n = 0
      const desktop = probe.desktop
      probe.desktop = async () => ++n === 3 ? { ...await desktop(), idleMs: 1219 } : desktop()
    }
    if (fault === 'stale') {
      const read = probe.read
      probe.read = () => read().replaceAll(done, 'OK-R031-older')
    }
    report = await runCard({ ctx, agent, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(45000)]),
      launch, pins: { ...pins, batchId }, doctor, probe, measurement: 'fixture' })
  } finally {
    const at = performance.now()
    await host.close()
    released = { at, end: performance.now() }
  }
  const summary = replayMeter(report.timeline)
  assert.equal(summary.userToNotificationMs, null)
  assert.equal(summary.userToFinalAnswerMs, null)
  assert.equal(summary.driverToIndependentReceiptMs, null)
  assert.equal(summary.mainActualSends, 0)
  assert.equal(summary.verified, !fault, JSON.stringify({ side, scenario, fault, reason: report.reason, methods, observed: report.observations.length }))
  assert.doesNotMatch(JSON.stringify(report.timeline), /PRIVATE_TREE|OK-R031|Card031[.]exe|app031/)
  const { writes, confirmations } = memory.sample.received
  assert.equal(report.verified, !fault, report.reason ?? fault)
  assert.ok(report.calls.length <= 2 && confirmations.length <= 1)
  if (!fault || confirmationFault) {
    const events = report.timeline.events
    const start = events.filter(e => e.kind === 'tool-start')[1].at
    const end = events.filter(e => e.kind === 'tool-end')[1].at
    const cleanup = events.find(e => e.kind === 'cleanup-start').at
    const [, before, after] = report.samples
    assert.ok(report.elapsedOriginMs + before.desktopWindow.end <= start, 'desktop before business')
    assert.ok(end <= report.elapsedOriginMs + after.desktopWindow.start, 'desktop after business')
    assert.ok(report.elapsedOriginMs + after.desktopWindow.end <= cleanup, 'desktop before cleanup')
  }
  if (!fault) {
    assert.ok(summary.validation.ok, JSON.stringify(summary.validation.issues))
    assert.equal(report.cleanup.verified, true)
    assert.equal(summary.tools.started, 2)
    if (side === 'P') {
      assert.equal(memory.sample.bridge.arm, 1)
      assert.equal(memory.sample.bridge.disarm, 1)
    }
    assert.equal(summary.binding.count, 1)
    assert.equal(summary.atomicActions.byType.setValue, 3)
    assert.equal(summary.atomicActions.byType.invoke, 1)
    assert.equal(summary.atomicActions.byType.getState, report.observations.length)
    assert.equal(writes.length, 3)
    assert.equal(confirmations.length, 1)
    const binding = ['getCapabilities', 'listApps', 'getCapabilities', 'getApp', 'listWindows']
    assert.deepEqual(methods.slice(0, binding.length), binding)
    // Each Plus edit shares a program with its readback; the binding is separate.
    assert.equal(summary.internalPrograms.started, side === 'S' ? 0 : methods.length - binding.length - writes.length)
    assert.equal(summary.internalPrograms.ended, summary.internalPrograms.started)
    assert.equal(report.receiptAt, 18000) // fixture clock, not a driver duration
    assert.ok(summary.driverToNotificationMs > 0 && summary.notificationAt <= released.at)
    assert.deepEqual(report.calls.map(c => c.name), ['cua_run_code', side === 'S' ? 'cua_run_code' : 'cua_fast_form'])
  } else if (confirmationFault) {
    assert.equal(report.reason, 'business')
    assert.doesNotMatch(JSON.stringify(report), /PRIVATE_FLAG/)
    assert.equal(report.events.filter(e => e.kind === 'receipt' && e.receipt === done).length, 1)
    assert.deepEqual(report.observations.map(o => o.writes), fault === 'after-idle' ? [0, 1, 2, 3, 4] : [0, 1, 2, 3])
    assert.equal(summary.driverToNotificationMs, null)
    assert.equal(summary.tools.started, 2)
  } else if (fault === 'stale' || fault === 'cleanup') {
    assert.equal(confirmations.length, 1)
    assert.equal(summary.driverToNotificationMs, null)
  } else {
    assert.equal(writes.length, fault === 'cancel' ? 1 : 0)
    assert.equal(confirmations.length, 0)
  }
  console.log(JSON.stringify({ hostVersion, side, scenario, fault, verified: report.verified, reason: report.reason,
    businessFailure: report.businessFailure,
    writes: writes.length, confirms: confirmations.length, methods, cleanup: report.cleanup.verified, released, timeline: report.timeline }))
}

await trial(side, scenario, fault)
