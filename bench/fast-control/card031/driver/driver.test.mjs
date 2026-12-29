import assert from 'node:assert/strict'
import test from 'node:test'
import { desktop, doctor, fixture, target, virtualCard } from '../integration/fixture.mjs'
import { runInNewContext } from 'node:vm'
import { createFormRunner } from '../../../../fast-control/forms/task.mjs'
import { checkDesktop, checkDoctor, checkProvider } from '../../../rc4/host/guard.mjs'
import { judgeReceipt } from '../receipt.mjs'
import { driveCard, verifyProvider } from './driver.mjs'
import { runCard } from './session.mjs'

test('exactly one pinned provider, isolated host and fixture; reject policy or identity drift', () => {
  for (const side of ['S', 'P']) {
    const { pins, sample, host, server } = fixture(side)
    assert.deepEqual(verifyProvider(pins, target, sample), { host, server })
    for (const bad of [
      { dsh: '0.3.0-rc.4' }, { helpers: [] }, { helpers: [server, { ...server, pid: 507 }] }, { hosts: [] }, { foreign: [7] },
      { helpers: fixture(side === 'S' ? 'P' : 'S').sample.helpers }, { files: { ...pins.files, exe: '0'.repeat(64) } },
      { fixtures: [] }, { home: 'C:\\Daily' }, { revision: 'b'.repeat(40) }, { sessionLocked: null },
      { patch: side === 'S' ? 'plus' : null }, { desktop: { ...desktop, locked: true } },
    ]) assert.throws(() => verifyProvider(pins, target, { ...sample, ...bad }))
  }
})

test('the original desktop, doctor and provider checks still require idle outside Card031', () => {
  const { sample, server } = fixture('S')
  for (const idleMs of [null, 0, 1999]) {
    const active = { ...desktop, idleMs }
    assert.throws(() => checkDesktop(active), /desktop active or idle unknown/)
    assert.throws(() => checkDoctor({ ...doctor, desktop: active }), /desktop active or idle unknown/)
    assert.throws(() => checkProvider({ ...sample, desktop: active }, server.path, null, sample.dsh),
      /desktop active or idle unknown/)
  }
  assert.equal(checkProvider(sample, server.path, null, sample.dsh), server)
})

// A fake dedicated host. P executes the real task entry. S gets a facade over the same memory receiver.
function offline(side, scenario = 'clear', mutate = () => {}) {
  const rig = virtualCard(side, scenario)
  const { sample, pins, card, launch, probe, events, event, done, memory, live, receive, appId, caps } = rig
  const agent = {}, calls = [], controller = new AbortController(), sessions = []
  let listener, guard, snapshot
  async function dispatch(method, params) {
    const exec = { name: 'cua', agent, arguments: { method, params } }
    if (guard(exec)) throw new Error('denied')
    const value = receive(method, params)
    if (method === 'getState') snapshot = value.snapshotId
    mutate(exec, value, rig.reads)
    listener(exec, { value, isError: false })
    return value
  }
  const bound = { appHandle: card.appHandle, windowId: card.windowId }
  const win = { windowId: bound.windowId,
    async getAccessibilityTree(options) { return (await dispatch('getState', { ...bound, ...options })).tree },
    setValue: (elementId, value) => dispatch('setValue', { ...bound, elementId, snapshotId: snapshot, value }),
    invoke: elementId => dispatch('invoke', { ...bound, elementId, snapshotId: snapshot }),
  }
  // Desktop public API: getApp refreshes capabilities, getWindow is a local wrapper.
  const raw = (method, params, value) => {
    const exec = { name: 'cua', agent, arguments: { method, params } }
    if (guard(exec)) throw new Error('denied')
    sessions.push(method)
    const result = { value, isError: false }
    mutate(exec, value, rig.reads, result)
    listener(exec, result)
    return value
  }
  const cua = {
    async getCapabilities() { return raw('getCapabilities', {}, { ...caps }) },
    async listApps() { return raw('listApps', {}, [{ id: appId, isRunning: true }]) },
    async getApp(selector) {
      await this.getCapabilities()
      const app = raw('getApp', { selector }, { appHandle: bound.appHandle })
      return { ...app, async getWindows() {
        return raw('listWindows', app, [{ windowId: win.windowId, title: 'Card031-ea123', isOnScreen: true }])
      }, async getWindow() { return win } }
    },
  }
  const context = { cua, setTimeout, performance, inspect() {} }
  const ctx = {
    on(name, callback) { assert.equal(name, 'tools/result'); listener = callback; return () => { listener = null } },
    tools: {
      get(name) { return name === 'cua_run_code' || (side === 'P' && name === 'cua_fast_form') ? { name } : undefined },
      guard(callback) { guard = callback; return () => { guard = null } },
      async execute(batch) {
        calls.push(...batch.calls)
        const [call] = batch.calls, args = JSON.parse(call.arguments)
        const value = call.name === 'cua_fast_form'
          ? await createFormRunner({ bridge: memory.bridge, bind: () => dispatch })(args, batch)
          : await runInNewContext(`(async () => {${args.code}})()`, context)
        return { results: [{ callId: call.id, result: { isError: false, value } }] }
      },
    },
  }
  const options = { ctx, agent, signal: controller.signal, pins, doctor, launch, probe }
  const run = () => {
    context.card031 = { app: bound, win }
    return driveCard({ ...options, target: card, sample: async () => structuredClone(sample),
      onCall: scenario === 'delayed' ? probe.startDelay : undefined })
  }
  return { calls, run, sample, memory, ctx, controller, live, options, sessions, events, finish(observations) {
    event('closed', { receipt: done })
    return judgeReceipt({ ...card, events, observations })
  } }
}

test('desktop sample window excludes later process checks and never adds a probe', async t => {
  const { options } = offline('S')
  const { observe } = options.probe
  let clock = 0, reads = 0
  t.mock.method(performance, 'now', () => clock)
  options.probe.desktop = async () => { reads++; clock += 10; return desktop }
  options.probe.observe = () => { clock += 100; return observe() }
  const result = await runCard(options)
  assert.equal(result.verified, true)
  assert.equal(reads, 5)
  const [, before, after] = result.samples
  for (const { desktopWindow, at } of result.samples) {
    assert.equal(desktopWindow.end - desktopWindow.start, 10)
    assert.equal(at - desktopWindow.end, 100)
  }
  assert.ok(before.desktopWindow.end <= result.calls[1].at)
  assert.ok(result.calls[1].end <= after.desktopWindow.start && after.at <= result.cleanup.at)
})

test('only a delayed business call signals the field delay, after the verified binding and before its first read', async () => {
  for (const side of ['S', 'P']) for (const scenario of ['delayed', 'clear']) {
    const order = []
    const trial = offline(side, scenario, (exec, value, count) => {
      if (exec.arguments.method === 'getState' && count === 1) order.push('first read')
    })
    const { probe } = trial.options
    const { observe, startDelay } = probe
    probe.observe = () => { order.push('sample'); return observe() }
    probe.startDelay = () => { order.push('start'); startDelay() }
    const report = await runCard(trial.options)
    assert.equal(report.verified, true)
    const expectedDelayEvents = scenario === 'delayed' ? ['start'] : []
    assert.deepEqual(order, ['sample', 'sample', ...expectedDelayEvents, 'first read', 'sample', 'sample'])
  }
})

test('a failed clock start never submits the business tool, but still closes the target', async () => {
  for (const side of ['S', 'P']) {
    const trial = offline(side, 'delayed')
    trial.options.probe.startDelay = () => { throw new Error('already exists') }
    const report = await runCard(trial.options)
    assert.equal(report.verified, false)
    assert.equal(report.reason, 'business')
    assert.equal(trial.calls.length, 1)
    assert.equal(report.cleanup.verified, true)
    assert.deepEqual(report.events.map(e => e.kind), ['shown', 'closed'])
  }
})

test('one real binding program and one business call per isolated card; require independent close and receipt', async () => {
  for (const scenario of ['clear', 'delayed']) for (const side of ['S', 'P']) {
    const trial = offline(side, scenario)
    const result = await runCard(trial.options)
    assert.equal(result.verified, true, JSON.stringify(result))
    assert.deepEqual(trial.sessions, ['getCapabilities', 'listApps', 'getCapabilities', 'getApp', 'listWindows'])
    assert.deepEqual(trial.calls.map(c => c.name), ['cua_run_code', side === 'S' ? 'cua_run_code' : 'cua_fast_form'])
    assert.deepEqual(result.calls.map(c => c.id), trial.calls.map(c => c.id))
    const [binding, business] = result.calls
    assert.ok(binding.end >= binding.at && business.at >= binding.end && business.end >= business.at)
    assert.ok(result.cleanup.at >= business.end && result.elapsedMs >= result.cleanup.at)
    assert.deepEqual(result.samples.map(s => s.stage), ['binding', 'before', 'after', 'cleanup'])
    assert.equal(result.target.appHandle, 'app031')
    assert.equal(result.bindingFailure, undefined)
    assert.equal(result.businessFailure, undefined)
    assert.equal(result.receiptAt, 18000) // synthetic target clock, not a host duration
    assert.equal(result.events.at(-1).kind, 'closed')
    assert.equal(result.cleanup.verified, true)
  }
})

test('stock dispatch-only invoke reaches the fifth read and independent receipt without a second submit', async () => {
  const trial = offline('S', 'clear', (exec, value) => {
    if (exec.arguments.method === 'invoke') delete value.foregroundChanged
  })
  const report = await runCard(trial.options)
  assert.equal(trial.memory.sample.received.confirmations.length, 1)
  assert.equal(report.events.filter(e => e.kind === 'receipt').length, 1)
  assert.deepEqual(report.observations.map(o => o.writes), [0, 1, 2, 3, 4])
  assert.equal(report.observations.at(-1).receipt, 'OK-R031-ea123')
  assert.equal(report.verified, true)
  assert.equal(report.verificationScope, 'functional')
  assert.deepEqual(report.confirmation, { resultObserved: true, dispatched: true,
    foregroundChanged: 'unknown', foregroundField: 'absent', readback: 'receipt-seen' })
})

// Desktop samples are preflight, before, after, then closing/cleanup.
function lowIdleAfter(trial) {
  let samples = 0
  trial.options.probe.desktop = async () => ++samples === 3 ? { ...desktop, idleMs: 1219 } : desktop
}

test('foreground changes and low post-call idle are recorded, not substituted for actual readback', async () => {
  const flags = [true, null, undefined]
  const trial = offline('S', 'clear', (exec, value) => {
    if (exec.arguments.method === 'setValue') {
      const flag = flags.shift()
      if (flag === undefined) delete value.foregroundChanged
      else value.foregroundChanged = flag
    }
    if (exec.arguments.method === 'invoke') value.foregroundChanged = true
  })
  lowIdleAfter(trial)
  const result = await runCard(trial.options)
  assert.equal(result.verified, true)
  assert.equal(result.cleanup.verified, true)
  assert.equal(trial.calls.length, 2)
  assert.deepEqual(result.events.map(e => e.kind), ['shown', 'ready', 'write', 'write', 'write', 'confirm', 'receipt', 'closed'])
  assert.deepEqual(result.observations.map(o => o.writes), [0, 1, 2, 3, 4])
  assert.equal(result.samples.find(s => s.stage === 'after').desktop.idleMs, 1219)
  assert.deepEqual(result.writeForegroundChanges, [true, null, 'unknown'])
  assert.equal(result.after, 'passed')
  assert.deepEqual(result.confirmation, { resultObserved: true, dispatched: true,
    foregroundChanged: true, readback: 'receipt-seen' })
})

test('unavailable foreground does not invalidate a fresh receipt, or leak arbitrary values', async () => {
  for (const field of [null, 'private-flag']) {
    const trial = offline('S', 'clear', (exec, value) => {
      if (exec.arguments.method === 'invoke') value.foregroundChanged = field
    })
    const report = await runCard(trial.options)
    assert.equal(report.verified, true)
    assert.equal(report.confirmation.foregroundChanged, field === null ? null : 'unknown')
    assert.equal(report.confirmation.foregroundField, field === null ? undefined : 'invalid')
    assert.doesNotMatch(JSON.stringify(report), /private-/)
  }
})

test('distinguish unconfirmed dispatch from failed readback and redact values', async () => {
  for (const [patch, dispatched, foregroundChanged] of [
    [{ dispatched: false }, false, false],
    [{ dispatched: undefined }, 'unknown', false],
    [{ dispatched: 'private-dispatch', foregroundChanged: { secret: 'private-extra' } }, 'unknown', 'unknown'],
  ]) {
    const trial = offline('S', 'clear', (exec, value) => {
      if (exec.arguments.method === 'invoke') Object.assign(value, patch)
    })
    const report = await runCard(trial.options)
    assert.equal(report.verified, false)
    assert.deepEqual(report.businessFailure, { stage: 'invoke', reason: 'unconfirmed', after: 'passed',
      confirmation: { resultObserved: true, dispatched, foregroundChanged, readback: 'not-started' } })
    assert.doesNotMatch(JSON.stringify(report), /private-/)
    assert.equal(trial.memory.sample.received.confirmations.length, 1)
  }
  for (const side of ['S', 'P']) {
    const trial = offline(side, 'clear', (exec, value) => {
      if (exec.arguments.method === 'getState' && value.tree.includes('OK-R031-ea123')) value.truncated = true
    })
    const report = await runCard(trial.options)
    assert.equal(report.verified, false)
    assert.deepEqual(report.businessFailure, { stage: 'receipt-read', reason: 'validation', after: 'passed',
      confirmation: { resultObserved: true, dispatched: true, foregroundChanged: false, readback: 'requested' } })
    assert.equal(trial.memory.sample.received.confirmations.length, 1)
  }
})

test('distinguish an outer failure after safe invoke from missing and failed action results', async () => {
  for (const [mode, stage, reason] of [['outer', 'program', 'call-failed'], ['lost', 'invoke', 'result-missing'],
    ['error', 'invoke', 'tool-error']]) {
    const trial = offline('S')
    const { on } = trial.ctx
    trial.ctx.on = (name, listener) => on(name, (exec, result) => {
      if (exec.arguments.method !== 'invoke') return listener(exec, result)
      if (mode === 'outer') listener(exec, result)
      if (mode === 'error') listener(exec, { isError: true, value: 'private-value' })
      throw new Error('private-detail')
    })
    const report = await runCard(trial.options)
    assert.equal(report.verified, false)
    assert.equal(trial.calls.length, 2)
    assert.equal(trial.memory.sample.received.confirmations.length, 1)
    assert.deepEqual(report.businessFailure, { stage, reason, after: 'passed', confirmation: {
      resultObserved: mode !== 'lost',
      dispatched: mode === 'outer' ? true : 'unknown', foregroundChanged: mode === 'outer' ? false : 'unknown',
      readback: 'not-started',
    } })
    assert.doesNotMatch(JSON.stringify(report), /private-/)
  }
})

test('a confirmation timeout preserves whether a matching result was observed, without another dispatch', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const resultObserved of [false, true]) {
    const trial = offline('S')
    const { on } = trial.ctx
    trial.ctx.on = (name, listener) => on(name, (exec, result) => {
      if (exec.arguments.method !== 'invoke') return listener(exec, result)
      t.mock.timers.tick(6000)
      if (resultObserved) listener(exec, { isError: false, value: {} })
      throw new Error('late confirmation')
    })
    const report = await runCard(trial.options)
    assert.equal(report.verified, false)
    assert.equal(trial.memory.sample.received.confirmations.length, 1)
    assert.equal(trial.calls.length, 2)
    assert.deepEqual(report.businessFailure, { stage: 'invoke', reason: 'timeout', after: 'passed',
      confirmation: { resultObserved, dispatched: 'unknown', foregroundChanged: 'unknown', readback: 'not-started' } })
  }
})

test('functional cards on both arms keep low or unknown idle through preflight and cleanup', async () => {
  for (const side of ['S', 'P']) for (const idleMs of [0, 1234, null]) {
    const trial = offline(side)
    const active = { ...desktop, idleMs }
    trial.options.doctor = { ...doctor, desktop: active }
    trial.options.probe.desktop = async () => active
    const result = await runCard(trial.options)
    assert.equal(result.verified, true, side + String(idleMs))
    assert.equal(result.businessFailure, undefined)
    assert.equal(result.observations.at(-1).writes, 4)
    assert.deepEqual(result.samples.map(s => s.desktop.idleMs), Array(4).fill(idleMs))
    assert.equal(trial.memory.sample.received.confirmations.length, 1)
  }
})

test('an actual provider mismatch after readback is not mislabelled as low idle', async () => {
  const trial = offline('S', 'clear', (exec, value, reads) => {
    if (exec.arguments.method === 'getState' && reads === 5) trial.live.helpers[0].pid++
  })
  lowIdleAfter(trial)
  const report = await runCard(trial.options)
  assert.equal(report.verified, false)
  assert.equal(report.businessFailure.stage, 'after')
  assert.equal(report.after, 'check-failed')
  assert.equal(report.businessFailure.after, 'check-failed')
  assert.equal(report.businessFailure.confirmation.readback, 'receipt-seen')
  assert.equal(trial.memory.sample.received.confirmations.length, 1)
})

test('post-check cannot replace the original exception or be suppressed by diagnostic state', async () => {
  const primary = new Error('first'), after = new Error('second')
  for (const failed of [true, false]) {
    const trial = offline('P') // direct form entry, no stock evaluator binding required
    if (failed) trial.ctx.tools.execute = async () => { throw primary }
    const progress = {}
    let checked = 0
    await assert.rejects(driveCard({ ...trial.options, target, progress, sample(phase) {
      if (phase === 'after') { checked++; throw after }
      return structuredClone(trial.sample)
    } }), error => error === (failed ? primary : after))
    assert.equal(checked, 1)
    assert.equal(progress.after, 'check-failed')
    assert.equal(progress.first.stage, failed ? 'program' : 'after')
  }
})

test('binding and business release the guard even if result unsubscription throws', async () => {
  for (const step of [1, 2]) {
    const trial = offline('P')
    const { ctx } = trial
    const { on, tools } = ctx
    const guard = tools.guard
    let guards = 0
    tools.guard = fn => {
      const off = guard(fn)
      guards++
      return () => { guards--; off() }
    }
    ctx.on = (name, fn) => {
      const off = on(name, fn)
      return () => {
        off()
        if (trial.calls.length === step) throw new Error('result detach failed')
      }
    }
    const outcome = await runCard(trial.options)
    assert.equal(outcome.verified, false)
    assert.equal(guards, 0)
    assert.equal(outcome.cleanup.verified, true)
    if (step === 2) assert.deepEqual(outcome.samples.map(s => s.stage), ['binding', 'before', 'after', 'cleanup'])
    assert.equal(trial.calls.length, step)
  }
})

test('preflight rejects a mixed registration or a reused agent before a second binding or cleanup', async () => {
  const wrong = offline('S')
  wrong.ctx.tools.get = () => true
  assert.equal((await runCard(wrong.options)).verified, false)
  assert.equal(wrong.calls.length, 0)
  const trial = offline('P')
  assert.equal((await runCard(trial.options)).verified, true)
  const replay = await runCard(trial.options)
  assert.equal(replay.verified, false)
  assert.equal(trial.calls.length, 2)
  assert.equal(trial.events.filter(e => e.kind === 'closed').length, 1)
})

test('binding records only the failing step and category, even if close is also unverified', async () => {
  for (const [step, reason] of [
    ['getCapabilities', 'validation'], ['refreshCapabilities', 'validation'], ['getApp', 'tool-error'],
  ]) {
    let reads = 0
    const trial = offline('S', 'clear', (exec, value, _, result) => {
      const method = exec.arguments.method
      if (method === 'getCapabilities') {
        const current = ++reads === 1 ? 'getCapabilities' : 'refreshCapabilities'
        if (step === current) value.systemInput = true
      }
      if (method === 'getApp') Object.assign(result, { isError: true, error: 'private-detail' })
    })
    const { probe } = trial.options, close = probe.close
    probe.close = () => ({ ...close(), exitCode: null })
    const report = await runCard(trial.options)
    assert.equal(report.reason, 'binding')
    assert.deepEqual(report.bindingFailure, { step, reason })
    assert.equal(report.cleanup.reason, 'close')
    assert.equal(report.calls.length, 1)
    assert.equal(report.observations.length, 0)
    assert.doesNotMatch(JSON.stringify(report), /private-detail/)
  }
})

test('a failed outer program before any CUA callback is not blamed on a capability or consent check', async () => {
  const trial = offline('P')
  trial.ctx.tools.execute = async ({ calls }) => ({ results: [{ callId: calls[0].id, result: { isError: true, error: 'private-detail' } }] })
  const report = await runCard(trial.options)
  assert.deepEqual(report.bindingFailure, { step: 'cua_run_code', reason: 'before-first-call' })
  assert.equal(report.verified, false)
  assert.equal(trial.sessions.length, 0)
  assert.doesNotMatch(JSON.stringify(report), /private-detail/)
})

test('recognize a workspace grant failure only on the binding program, without its error text', async () => {
  const trial = offline('S')
  let onResult
  trial.ctx.on = (_, fn) => { onResult = fn; return () => { onResult = null } }
  trial.ctx.tools.execute = async ({ calls: [call], agent }) => {
    const text = 'Error: code run failed (worker-exit): sandbox-local: windows-acl workspace grant failed: private-detail'
    const result = { isError: true, content: [{ type: 'text', text }] }
    onResult({ name: call.name, callId: call.id, agent }, result)
    return { results: [{ callId: call.id, result }] }
  }
  const report = await runCard(trial.options)
  assert.deepEqual(report.bindingFailure, { step: 'cua_run_code', reason: 'workspace-grant' })
  assert.doesNotMatch(JSON.stringify(report), /private-detail/)
  assert.equal(onResult, null)
})

test('never open an app under a mismatched PID, HWND, session, selector, start time or server', async () => {
  for (const corrupt of [
    p => { p.card.pid++ }, p => { p.card.windowId = '321' }, p => { p.sid++ },
    p => { p.card.start = '501235' }, p => { p.helpers = [] },
  ]) {
    const trial = offline('P')
    corrupt(trial.live)
    const report = await runCard(trial.options)
    assert.equal(report.verified, false)
    assert.deepEqual(report.bindingFailure, { step: 'getApp', reason: 'identity' })
    assert.ok(!trial.sessions.includes('getApp'))
    assert.equal(trial.memory.sample.received.writes.length, 0)
  }
  for (const method of ['listApps', 'listWindows']) {
    const trial = offline('S', 'clear', (exec, value) => {
      if (exec.arguments.method === method) value[0][method === 'listApps' ? 'id' : 'windowId'] = 'wrong'
    })
    const outcome = await runCard(trial.options)
    assert.equal(outcome.verified, false)
    assert.deepEqual(outcome.bindingFailure, { step: method, reason: 'validation' })
    assert.equal(trial.calls.length, 1)
    assert.equal(trial.events.at(-1).kind, 'closed')
    assert.equal((await runCard(trial.options)).reason, 'TASK_REPLAY')
  }
})

test('exclude extra, truncated or missing rows and failed or unverified cleanup, even after business success', async () => {
  for (const corrupt of [
    p => { p.read = () => '' },
    p => { const read = p.read; p.read = () => read().slice(0, -1) },
    p => { const read = p.read; p.read = () => read() + '\n' },
    p => { const read = p.read; p.read = () => read().split('\n').slice(0, -2).join('\n') + '\n' },
    p => { const close = p.close; p.close = () => ({ ...close(), exitCode: 3 }) },
    p => { const close = p.close; p.close = () => ({ ...close(), exitCode: null }) },
    p => { p.close = () => { throw new Error('lost ownership') } },
    (p, live) => { const close = p.close; p.close = () => { live.hosts[0].start = '777'; return close() } },
  ]) {
    const trial = offline('P')
    corrupt(trial.options.probe, trial.live)
    const outcome = await runCard(trial.options)
    assert.equal(trial.memory.sample.received.confirmations.length, 1)
    assert.equal(outcome.verified, false)
    assert.equal(outcome.receiptAt, null)
  }
})

test('retain partial observations and still verify cleanup after abort, but never accept a late cancellation', async () => {
  const first = offline('P', 'clear', (exec, value) => {
    if (exec.arguments.method === 'setValue') first.controller.abort()
  })
  const interrupted = await runCard(first.options)
  assert.equal(interrupted.verified, false)
  assert.equal(interrupted.cleanup.verified, true)
  assert.ok(interrupted.observations.length > 0 && interrupted.observations.every(frame => frame.writes === 0))
  assert.equal(first.memory.sample.received.writes.length, 1)
  const last = offline('S')
  const close = last.options.probe.close
  last.options.probe.close = () => { last.controller.abort(); return close() }
  const cancelled = await runCard(last.options)
  assert.equal(cancelled.verified, false)
  assert.equal(cancelled.cleanup.verified, true)
  assert.equal(cancelled.events.at(-1).kind, 'closed')
  assert.equal(last.calls.length, 2)
})

test('a failed doctor or locked preflight does not dispatch, approve, probe again or close a window', async () => {
  for (const failed of ['doctor', 'desktop']) {
    const trial = offline('P')
    if (failed === 'doctor') trial.options.doctor = { ...doctor, ready: false }
    else trial.options.probe.desktop = async () => ({ ...desktop, locked: true })
    const report = await runCard(trial.options)
    assert.equal(report.verified, false)
    assert.equal(report.cleanup.verified, false)
    assert.equal(trial.calls.length, 0)
    assert.equal(trial.events.at(-1).kind, 'ready')
  }
})

test('clear and delayed: one dedicated call each, actual readbacks plus independent target evidence', async () => {
  for (const scenario of ['clear', 'delayed']) for (const side of ['S', 'P']) {
    const trial = offline(side, scenario)
    const result = await trial.run()
    assert.equal(trial.calls.length, 1)
    assert.equal(trial.calls[0].name, side === 'S' ? 'cua_run_code' : 'cua_fast_form')
    assert.equal(trial.finish(result.observations).verified, true)
    await assert.rejects(trial.run(), /REPLAY/)
    assert.equal(trial.calls.length, 1)
  }
})

test('reject wrong actual window, stale snapshot or unreadable frame without any subsequent write', async () => {
  for (const side of ['S', 'P']) for (const corrupt of [
    value => { value.windowId = '124' }, value => { value.appHandle = 'other' },
    value => { value.hasUnreadableElements = true }, value => { value.truncated = true },
    value => { value.snapshotId = 'view-1' },
  ]) {
    const trial = offline(side, 'clear', (exec, value) => {
      if (exec.arguments.method === 'getState' && value.tree.includes('R031-01-ea123')) corrupt(value)
    })
    await assert.rejects(trial.run())
    assert.equal(trial.memory.sample.received.writes.length, 1)
    assert.equal(trial.memory.sample.received.confirmations.length, 0)
  }
})

test('reject provider replacement even after receipt; no second attempt', async () => {
  for (const side of ['S', 'P']) {
    const trial = offline(side, 'clear', exec => {
      if (exec.arguments.method === 'invoke') trial.sample.helpers[0].pid++
    })
    await assert.rejects(trial.run())
    assert.equal(trial.memory.sample.received.confirmations.length, 1)
  }
})

test('refuse a mixed or absent route before dispatch and never continue after cancellation', async () => {
  for (const side of ['S', 'P']) {
    const wrong = offline(side)
    wrong.ctx.tools.get = name => name === 'cua_run_code' || (side === 'S' && name === 'cua_fast_form') ? { name } : undefined
    await assert.rejects(wrong.run(), /PROVIDER_MISMATCH/)
    assert.equal(wrong.calls.length, 0)
    const cancelled = offline(side, 'clear', (exec, value) => {
      if (exec.arguments.method === 'getState' && value.tree.includes('N031-02-ea123')) cancelled.controller.abort()
    })
    await assert.rejects(cancelled.run())
    assert.equal(cancelled.memory.sample.received.writes.length, 2)
    assert.equal(cancelled.memory.sample.received.confirmations.length, 0)
  }
})

test('a stalled child call receives the same six-second cancellation inside either outer call', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const side of ['S', 'P']) {
    const trial = offline(side)
    let aborted = false, guard
    trial.ctx.tools.guard = fn => { guard = fn; return () => {} }
    trial.ctx.tools.execute = async ({ agent, signal }) => {
      assert.equal(guard({ name: 'cua', agent, arguments: { method: 'getState', params: { appHandle: 'app031',
        windowId: '123', showDiff: false, maxElements: 256, maxDepth: 16 } } }), undefined)
      t.mock.timers.tick(5999)
      assert.equal(signal.aborted, false)
      t.mock.timers.tick(1)
      aborted = signal.aborted
      throw new Error('stalled')
    }
    await assert.rejects(trial.run(), /stalled/)
    assert.equal(aborted, true)
  }
})
