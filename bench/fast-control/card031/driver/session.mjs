// Trusted isolated host only: never launches an app, supplies consent or retries a card.
import assert from 'node:assert/strict'
import { win32 } from 'node:path'
import { checkInteractiveDoctor, checkUnlockedDesktop } from '../../../rc4/host/guard.mjs'
import { judgeReceipt } from '../receipt.mjs'
import { VERIFICATION_SCOPE } from '../lab/plan.mjs'
import { checkRegistration, driveCard, executeCardCall, verifyProvider } from './driver.mjs'
import { bindingCall } from './program.mjs'
import { captureCard } from '../integration/capture.mjs'

// Capture the raw results rather than parsing evaluator display text. On Desktop getApp
// refreshes capabilities and getWindow returns a local wrapper after listWindows.
async function bind({ ctx, agent, signal }, launch, path, { beforeGrant, record, progress }) {
  const { taskId, windowId } = launch
  const call = bindingCall({ taskId, windowId, appId: path })
  const steps = ['getCapabilities', 'listApps', 'getCapabilities', 'getApp', 'listWindows']
  const stop = new AbortController()
  const linked = AbortSignal.any([signal, stop.signal, AbortSignal.timeout(45000)])
  let pending, caps, appId, appHandle
  // Only hard-coded labels cross the reporting boundary, never arguments or exception text.
  let index = 0
  function guard(exec) {
    if (exec.agent !== agent || exec.name !== 'cua') return
    try {
      linked.throwIfAborted()
      progress.step = index === 2 ? 'refreshCapabilities' : steps[index] ?? 'unexpected'
      progress.reason = 'guard'
      const { method, params } = exec.arguments
      assert.ok(!pending && index < steps.length && method === steps[index])
      if (method === 'getApp') {
        assert.ok(appId && params.selector === appId)
        progress.reason = 'identity'
        beforeGrant(caps)
        linked.throwIfAborted()
      }
      if (method === 'listWindows') assert.equal(params.appHandle, appHandle)
      progress.reason = 'await-result'
      pending = exec
    } catch (error) {
      stop.abort(error)
      return { reason: 'INVALID_CARD_BINDING' }
    }
  }
  function onResult(exec, result) {
    if (exec.agent !== agent || stop.signal.aborted) return
    if (exec.name === call.name && exec.callId === call.id && progress.reason === 'before-first-call') {
      const prefix = 'Error: code run failed (worker-exit): sandbox-local: windows-acl workspace grant failed:'
      if (result?.isError === true && Array.isArray(result.content) && result.content.some(block =>
        block?.type === 'text' && typeof block.text === 'string' && block.text.startsWith(prefix))) {
        progress.reason = 'workspace-grant'
      }
      return
    }
    if (exec.name !== 'cua') return
    try {
      progress.reason = pending === exec && result.isError === true ? 'tool-error' : 'validation'
      assert.ok(pending === exec && result.isError === false)
      pending = undefined
      const value = result.value, method = steps[index]
      if (method === 'getCapabilities') {
        const { platform, sessionLocked, systemInput, methods } = value
        assert.ok(platform === 'windows' && sessionLocked === false && systemInput === false)
        caps = { platform, sessionLocked, systemInput, methods }
      } else if (method === 'listApps') {
        const found = value.filter(a => a.id === path && a.isRunning === true)
        assert.equal(found.length, 1)
        appId = found[0].id
      } else if (method === 'getApp') {
        appHandle = value.appHandle
        assert.ok(typeof appHandle === 'string' && appHandle.trim() && appHandle.length <= 256)
      } else {
        const visible = value.filter(w => w.isOnScreen !== false)
        assert.ok(visible.length === 1 && visible[0].isOnScreen === true &&
          visible[0].windowId === windowId && visible[0].title === 'Card031-' + taskId)
      }
      index++
      progress.reason = 'after-result'
    } catch (error) { stop.abort(error) }
  }
  await executeCardCall({ ctx, agent, signal: linked, call, onCall: record, guard, record: onResult })
  assert.ok(!pending && index === steps.length)
  return { ...launch, appId, appHandle }
}

const opened = new WeakSet()

export async function runCard(options) {
  const { ctx, agent, signal, probe, doctor } = options
  const { pins, launch } = structuredClone({ pins: options.pins, launch: options.launch })
  const { root, side, revision } = pins
  const { taskId, scenario, pid, start, windowId } = launch
  const path = win32.join(root, 'Card031.exe')
  const report = { side, revision, taskId, scenario, verified: false, reason: null, receiptAt: null,
    verificationScope: VERIFICATION_SCOPE, writeForegroundChanges: [], confirmation: null, after: 'not-run',
    calls: [], samples: [], observations: [], events: [], cleanup: { verified: false } }
  if (opened.has(agent)) return { ...report, reason: 'TASK_REPLAY' }
  opened.add(agent)
  const capture = options.measurement && captureCard({ ...options, pins, launch })
  const started = performance.now()
  if (capture) report.elapsedOriginMs = started // The timeline uses performance.now() without subtracting this origin.
  const elapsed = () => performance.now() - started
  function record({ name, id }) {
    const entry = { name, id, at: elapsed() }
    const finish = capture?.call(id, name, !report.calls.length)
    report.calls.push(entry)
    return () => { entry.end = elapsed(); finish?.() }
  }
  let initial, caps, preflight, stage = 'preflight'
  async function measureDesktop() {
    const start = elapsed()
    const desktop = await probe.desktop()
    return { desktop, desktopWindow: { start, end: elapsed() } }
  }
  function sample(phase, { desktop, desktopWindow }) {
    const closed = phase === 'cleanup'
    const snapshot = { ...probe.observe(), desktop, ...caps }
    report.samples.push({ ...structuredClone(snapshot), desktopWindow, stage: phase, at: elapsed() })
    assert.equal(snapshot.sid, doctor.session.sid)
    assert.deepEqual(snapshot.card, closed ? null : { ...launch, path, title: 'Card031-' + taskId })
    const identity = verifyProvider(pins, launch, snapshot, { closed })
    initial ??= structuredClone(identity)
    assert.deepEqual(identity, initial)
    return snapshot
  }
  try {
    checkInteractiveDoctor(doctor)
    checkRegistration(ctx, agent, side)
    assert.ok(['clear', 'delayed'].includes(scenario) && /^[1-9][0-9]*$/.test(start))
    preflight = await measureDesktop()
    checkUnlockedDesktop(preflight.desktop)
  } catch {
    report.reason = stage
    capture?.finish(report, signal)
    return { ...report, elapsedMs: elapsed() }
  }
  const progress = { step: 'cua_run_code', reason: 'before-first-call' }
  const business = { writeForegroundChanges: report.writeForegroundChanges }
  try {
    stage = 'binding'
    report.target = await bind(options, launch, path, { record, progress,
      beforeGrant(value) { caps = value; sample('binding', preflight) } })
    stage = 'business'
    await driveCard({ ctx, agent, signal, doctor, pins, target: report.target, progress: business,
      onCall(call) {
        if (scenario === 'delayed') probe.startDelay()
        return record(call)
      },
      onObservation(frame) { report.observations.push(frame); capture?.observe(frame) },
      sample: async phase => sample(phase, await measureDesktop()) })
  } catch {
    report.reason = stage
    if (stage === 'binding') report.bindingFailure = { ...progress }
    if (stage === 'business') {
      const { first = { stage: 'before', reason: 'check-failed' }, confirmation = null, after = 'not-run' } = business
      report.businessFailure = { ...first, confirmation, after }
    }
  } finally {
    report.confirmation = business.confirmation ?? null
    report.after = business.after ?? 'not-run'
    report.cleanup.at = elapsed()
    capture?.cleaning()
    try {
      stage = 'close'
      checkUnlockedDesktop(await probe.desktop())
      const exit = report.cleanup.exit = await probe.close()
      assert.deepEqual(exit, { pid, start, windowId, exitCode: 0 })
      stage = 'read'
      const lines = await probe.read()
      const rows = lines.split(/\r?\n/)
      assert.equal(rows.pop(), '') // require a final newline, preserve every other line
      report.events = rows.map(line => JSON.parse(line))
      stage = 'cleanup'
      sample('cleanup', await measureDesktop())
      report.cleanup.verified = true
    } catch { report.reason ??= stage; report.cleanup.reason = stage }
  }
  if (signal.aborted) report.reason = 'CANCELLED'
  if (!report.reason) Object.assign(report, judgeReceipt({ ...report.target, events: report.events, observations: report.observations }))
  capture?.finish(report, signal)
  report.elapsedMs = elapsed()
  return report
}
