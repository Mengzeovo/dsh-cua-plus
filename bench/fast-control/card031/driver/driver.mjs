import assert from 'node:assert/strict'
import { win32 } from 'node:path'
import { checkInteractiveDoctor, checkInteractiveProvider, helper } from '../../../rc4/host/guard.mjs'
import { DSH_VERSION } from '../lab/plan.mjs'
import { cardCall, cardReader, formArgs } from './program.mjs'

// Compare a fresh guest snapshot with independently frozen launch/build pins. Never probe this desktop.
export function verifyProvider({ root, side, revision, files }, target, sample, { closed = false } = {}) {
  assert.ok(side === 'S' || side === 'P')
  const plus = side === 'P'
  assert.match(revision, /^[0-9a-f]{40}$/)
  assert.ok(win32.isAbsolute(root) && win32.normalize(root) === root && win32.basename(root) === 'card031-' + target.taskId)
  assert.ok(Number.isSafeInteger(target.pid) && target.pid > 0)
  for (const key of ['archive', 'target', 'exe', 'js', 'protocol']) assert.match(files[key], /^[0-9a-f]{64}$/)
  if (plus) assert.match(files.patch, /^[0-9a-f]{64}$/)
  else assert.equal(files.patch, null)
  assert.equal(sample.revision, revision)
  assert.equal(sample.root, root)
  assert.equal(sample.side, side)
  assert.deepEqual(sample.files, files)
  assert.equal(sample.home, win32.join(root, 'home'))
  assert.deepEqual(sample.foreign, [])
  assert.deepEqual(sample.fixtures, closed ? [] : [{ ProcessId: target.pid, ExecutablePath: win32.join(root, 'Card031.exe') }])
  const patch = plus ? win32.join(root, 'plus/dev/cua-mcp.patch.yml') : null
  const path = win32.join(root, plus ? 'plus/native/bin/win-x64/dsh-cua-windows.exe' : helper)
  const server = checkInteractiveProvider(sample, path, patch, DSH_VERSION)
  const profiles = sample.hosts.filter(h => h.profile)
  assert.equal(profiles.length, 1)
  const [host] = profiles
  assert.ok(host.patch === plus && (!plus || host.patchMatched === true))
  assert.ok(Number.isSafeInteger(host.pid) && host.pid > 0 && /^[1-9][0-9]*$/.test(host.start))
  assert.ok(sample.hosts.every(h => h.path === win32.join(root, 'DeepSeek Harness.exe') && (!h.patch || (plus && h.patchMatched))))
  return { host, server }
}

const used = new WeakSet()

export function checkRegistration(ctx, agent, side) {
  assert.ok(!used.has(agent), 'TASK_REPLAY')
  assert.ok(ctx.tools.get('cua_run_code', agent) && !ctx.tools.get('cua', agent) &&
    Boolean(ctx.tools.get('cua_fast_form', agent)) === (side === 'P'), 'PROVIDER_MISMATCH')
}

// One submitted outer tool call, including all internal dispatches and the whole result wait.
export async function executeCardCall({ ctx, agent, signal, call, onCall, guard, record }) {
  signal.throwIfAborted()
  const offGuard = ctx.tools.guard(guard)
  let offResult
  try {
    offResult = ctx.on('tools/result', record)
    const finish = onCall?.(call)
    try {
      const { results } = await ctx.tools.execute({ agent, signal, calls: [call] })
      signal.throwIfAborted()
      assert.ok(results.length === 1 && results[0].callId === call.id && results[0].result.isError === false)
      return results[0]
    } finally { finish?.() }
  } finally {
    try { offResult?.() } finally { offGuard() }
  }
}

// Caller supplies a fresh, already authorized dedicated Agent. Save the target's JSONL separately.
// This does not grant consent, launch anything, close windows, or decide receipt success.
export async function driveCard({ ctx, agent, signal, target, pins, doctor, sample, onCall, onObservation, progress = {} }) {
  checkInteractiveDoctor(doctor)
  checkRegistration(ctx, agent, pins.side)
  used.add(agent)
  const before = structuredClone(verifyProvider(pins, target, await sample('before')))
  const { side } = pins, { appHandle, windowId, scenario } = target
  const call = cardCall(side, target), args = formArgs(target)
  const read = cardReader(args, scenario)
  const fields = [args, ...args.extraFields]
  const observations = [], seen = new Set()
  const stop = new AbortController()
  const linked = AbortSignal.any([signal, stop.signal, AbortSignal.timeout(45000)])
  let writes = 0, pending, view, snapshot, deadline
  // Only fixed labels and scalar flags may survive an abort. Never copy a tool result or error.
  let step = 'program', completed = false, primaryFailed = false
  function fail(stage, reason) { progress.first ??= { stage, reason } }
  const flag = value => typeof value === 'boolean' || value === null ? value : 'unknown'
  function guard(exec) {
    if (exec.name !== 'cua' || exec.agent !== agent) return
    try {
      linked.throwIfAborted()
      assert.ok(!pending)
      const { method, params: p } = exec.arguments
      assert.ok(p.appHandle === appHandle && p.windowId === windowId)
      if (method === 'getState') {
        assert.ok(p.showDiff === false && p.maxElements === 256 && p.maxDepth === 16 && seen.size < 80)
        // Both programs check their own task budget. Also interrupt a stuck native call.
        if (!seen.size) deadline = setTimeout(() => {
          fail(step, 'timeout')
          stop.abort(new Error('CARD_TIMEOUT'))
        }, args.timeoutMs)
        step = writes === 4 ? 'receipt-read' : 'getState'
        if (writes === 4) progress.confirmation.readback = 'requested'
      } else {
        assert.ok(snapshot && view.fields.标题 !== null && writes < 4)
        const id = side === 'P' ? /^fast:[a-f0-9-]{36}:(.+)$/i.exec(p.snapshotId)?.[1] : p.snapshotId
        assert.equal(id, snapshot)
        if (writes < 3) {
          const { field, value } = fields[writes]
          assert.ok(method === 'setValue' && p.elementId === view.ids[field] && p.value === value)
          step = 'setValue'
        } else {
          assert.ok(method === 'invoke' && p.elementId === view.ids[args.confirm])
          step = 'invoke'
          progress.confirmation = { resultObserved: false, dispatched: 'unknown', foregroundChanged: 'unknown', readback: 'not-started' }
        }
      }
      snapshot = undefined
      pending = exec
    } catch (error) {
      if (pending) fail(step, 'result-missing')
      else fail('dispatch', linked.aborted ? 'aborted' : 'guard')
      stop.abort(error)
      return { reason: 'INVALID_CARD_DISPATCH' }
    }
  }
  function record(exec, result) {
    if (exec.name !== 'cua' || exec.agent !== agent) return
    let reason = 'validation'
    try {
      if (pending === exec && step === 'invoke' && result != null) progress.confirmation.resultObserved = true
      if (pending === exec && result?.isError === true) reason = 'tool-error'
      assert.ok(pending === exec && result.isError === false)
      pending = undefined
      const v = result.value
      if (exec.arguments.method !== 'getState') {
        const dispatched = v?.dispatched, foregroundChanged = v?.foregroundChanged
        if (step === 'invoke') {
          progress.confirmation.dispatched = flag(dispatched)
          progress.confirmation.foregroundChanged = flag(foregroundChanged)
          if (dispatched === true && progress.confirmation.foregroundChanged === 'unknown') {
            progress.confirmation.foregroundField = Object.hasOwn(v, 'foregroundChanged') ? 'invalid' : 'absent'
          }
        } else {
          progress.writeForegroundChanges?.push(flag(foregroundChanged))
        }
        reason = 'unconfirmed'
        assert.equal(dispatched, true) // Foreground is telemetry, not the functional verdict.
        writes++
        return
      }
      assert.ok(v.appHandle === appHandle && v.windowId === windowId && v.truncated === false && v.hasUnreadableElements === false)
      const visible = v.windows.filter(w => w.isOnScreen !== false)
      assert.ok(visible.length === 1 && visible[0].windowId === windowId && visible[0].isOnScreen === true &&
        visible[0].title === 'Card031-' + args.taskId)
      snapshot = v.snapshotId
      assert.ok(typeof snapshot === 'string' && snapshot && !seen.has(snapshot))
      seen.add(snapshot)
      view = read(v.tree, writes)
      if (writes === 4) progress.confirmation.readback = view.receipt === args.receipt ? 'receipt-seen' : 'observed'
      if (view.receipt === args.receipt) clearTimeout(deadline)
      observations.push({ appHandle, windowId, writes, fields: view.fields, receipt: view.receipt })
      onObservation?.(structuredClone(observations.at(-1)))
    } catch (error) {
      fail(step, reason)
      stop.abort(error)
    } finally { step = 'program' }
  }
  try {
    const { callId, result } = await executeCardCall({ ctx, agent, signal: linked, call, onCall, guard, record })
    completed = true
    assert.ok(!pending)
    assert.ok(writes === 4 && view?.receipt === args.receipt)
    if (side === 'P') {
      const report = result.value
      assert.ok(report.outcome === 'verified' && report.confirmation === 'verified' && report.guardDisarmed === true &&
        report.modelCalls === 0 && report.writes === 4 && report.verifiedSteps === 4 && report.observations === observations.length)
    }
    return { callId, observations }
  } catch (error) {
    primaryFailed = true
    if (pending) fail(step, 'result-missing')
    else fail('program', linked.aborted ? 'aborted' : completed ? 'validation' : 'call-failed')
    throw error
  } finally {
    clearTimeout(deadline)
    try {
      assert.deepEqual(verifyProvider(pins, target, await sample('after')), before)
      progress.after = 'passed'
      signal.throwIfAborted()
    } catch (error) {
      progress.after ??= 'check-failed'
      if (!primaryFailed) {
        fail('after', progress.after === 'passed' ? 'aborted' : 'check-failed')
        throw error
      }
      // The primary error is already propagating. Do not replace it in finally.
    }
  }
}
