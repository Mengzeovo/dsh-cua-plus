import assert from 'node:assert/strict'
import { win32 } from 'node:path'
import test from 'node:test'
import { helper } from '../../../rc4/host/guard.mjs'
import { runInNewContext } from 'node:vm'
import { createFormRunner } from '../../../../fast-control/forms/task.mjs'
import { windowFixture } from '../../forms-host/window.mjs'
import { judgeReceipt } from '../receipt.mjs'
import { driveCard, verifyProvider } from './driver.mjs'
import { runCard } from './session.mjs'

const target = { taskId: 'ea123', pid: 705, scenario: 'clear', appHandle: 'app031', windowId: '123' }
const root = 'C:\\Lab\\card031-ea123'
const desktop = { sessionFlags: 1, locked: false, logonUI: false, idleMs: 2100 }
const doctor = { machine: 'DSH-CUA-WIN11', feature: 'doctor', ready: true, desktop,
  session: { vm: 'VMware', sid: 1, shell: true, busy: [] } }

function fixture(side) {
  const plus = side === 'P'
  const patch = plus ? win32.join(root, 'plus/dev/cua-mcp.patch.yml') : null
  const server = { path: win32.join(root, plus ? 'plus/native/bin/win-x64/dsh-cua-windows.exe' : helper),
    server: true, pid: 506, start: '666001' }
  const host = { path: win32.join(root, 'DeepSeek Harness.exe'), pid: 404, start: '555000', profile: true,
    patch: plus, patchMatched: plus }
  const files = { archive: '1'.repeat(64), target: '2'.repeat(64), exe: '3'.repeat(64), js: '4'.repeat(64),
    protocol: '5'.repeat(64), patch: plus ? '6'.repeat(64) : null }
  const pins = { root, side, revision: 'a'.repeat(40), files }
  const sample = { ...structuredClone(pins), dsh: '0.3.0-rc.4', patch, desktop, platform: 'windows', sessionLocked: false,
    methods: ['getState', 'setValue', 'invoke', 'screenshot'], systemInput: false, foreign: [], hosts: [host],
    helpers: [server], home: win32.join(root, 'home'), fixtures: [{ ProcessId: 705, ExecutablePath: win32.join(root, 'Card031.exe') }] }
  return { pins, sample, host, server }
}

test('exactly one pinned provider, isolated host and fixture; reject policy or identity drift', () => {
  for (const side of ['S', 'P']) {
    const { pins, sample, host, server } = fixture(side)
    assert.deepEqual(verifyProvider(pins, target, sample), { host, server })
    for (const bad of [
      { helpers: [] }, { helpers: [server, { ...server, pid: 507 }] }, { hosts: [] }, { foreign: [7] },
      { helpers: fixture(side === 'S' ? 'P' : 'S').sample.helpers }, { files: { ...pins.files, exe: '0'.repeat(64) } },
      { fixtures: [] }, { home: 'C:\\Daily' }, { revision: 'b'.repeat(40) }, { sessionLocked: null },
      { patch: side === 'S' ? 'plus' : null }, { desktop: { ...desktop, idleMs: 0 } },
    ]) assert.throws(() => verifyProvider(pins, target, { ...sample, ...bad }))
  }
})

// A fake dedicated host. P executes the real task entry. S gets a facade over the same memory receiver.
function offline(side, scenario = 'clear', mutate = () => {}) {
  const { sample, pins } = fixture(side)
  const agent = {}, calls = [], controller = new AbortController()
  const card = { ...target, scenario }
  const events = [], state = { 编号: '', 备注: '', 标题: '' }
  const done = 'OK-R031-ea123'
  function event(kind, extra = {}) {
    events.push({ ...card, kind, seq: events.length + 1, at: events.length * 3000, fields: { ...state }, receipt: null, ...extra })
  }
  event('shown', scenario === 'clear' ? {} : { fields: { ...state, 标题: null } })
  event('ready')
  let listener, guard, snapshot, reads = 0
  const memory = windowFixture({ args: { ...card, extraFields: true, receipt: done } }, (kind, data) => {
    if (kind === 'write') { state[data.field] = data.value; event(kind, data) }
    if (kind === 'confirm') event(kind, data)
    if (kind === 'receipt') event(kind, { ...data, receipt: data.value })
  })
  const lease = memory.bridge.arm()
  async function dispatch(method, params) {
    const exec = { name: 'cua', agent, arguments: { method, params } }
    if (guard(exec)) throw new Error('denied')
    const raw = method === 'getState' || side === 'P' ? params : { ...params, snapshotId: `fast:${lease.guardId}:${snapshot}` }
    const value = memory.receive({ method, params: raw })
    if (method === 'getState') {
      snapshot = value.snapshotId; reads++
      value.windows[0].title = 'Card031-ea123'
      value.tree = value.tree.replace('PRIVATE_TREE', 'Card031-ea123')
      if (scenario === 'delayed' && reads <= 2) value.tree = value.tree.split('\n').filter(l => !l.includes('标题')).join('\n')
    }
    mutate(exec, value, reads)
    listener(exec, { value, isError: false })
    return value
  }
  const bound = { appHandle: card.appHandle, windowId: card.windowId }
  const win = { windowId: bound.windowId,
    async getAccessibilityTree(options) { return (await dispatch('getState', { ...bound, ...options })).tree },
    setValue: (elementId, value) => dispatch('setValue', { ...bound, elementId, snapshotId: snapshot, value }),
    invoke: elementId => dispatch('invoke', { ...bound, elementId, snapshotId: snapshot }),
  }
  // rc.4 public API: getApp refreshes capabilities, getWindow is a local wrapper.
  const appId = win32.join(root, 'Card031.exe')
  const launch = { taskId: card.taskId, scenario, pid: card.pid, start: '501234', windowId: card.windowId }
  const caps = { platform: 'windows', sessionLocked: false, systemInput: false, methods: sample.methods }
  const sessions = [], live = { ...sample, card: { ...launch, title: 'Card031-ea123', path: appId }, sid: 1 }
  const raw = (method, params, value) => {
    const exec = { name: 'cua', agent, arguments: { method, params } }
    if (guard(exec)) throw new Error('denied')
    sessions.push(method)
    mutate(exec, value, reads)
    listener(exec, { value, isError: false })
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
  const probe = {
    desktop: async () => desktop, observe: () => structuredClone(live),
    close() {
      event('closed', { receipt: memory.sample.received.receipt })
      live.fixtures = []; live.card = null
      return { pid: card.pid, start: launch.start, windowId: card.windowId, exitCode: 0 }
    },
    read: () => events.map(e => JSON.stringify(e) + '\r\n').join(''),
  }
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
    return driveCard({ ...options, target: card, sample: async () => structuredClone(sample) })
  }
  return { calls, run, sample, memory, ctx, controller, live, options, sessions, events, finish(observations) {
    event('closed', { receipt: done })
    return judgeReceipt({ ...card, events, observations })
  } }
}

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
    assert.equal(result.receiptAt, 18000) // synthetic target clock, not a host duration
    assert.equal(result.events.at(-1).kind, 'closed')
    assert.equal(result.cleanup.verified, true)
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

test('never open an app under a mismatched PID, HWND, session, selector, start time or server', async () => {
  for (const corrupt of [
    p => { p.card.pid++ }, p => { p.card.windowId = '321' }, p => { p.sid++ },
    p => { p.card.start = '501235' }, p => { p.helpers = [] },
  ]) {
    const trial = offline('P')
    corrupt(trial.live)
    assert.equal((await runCard(trial.options)).verified, false)
    assert.ok(!trial.sessions.includes('getApp'))
    assert.equal(trial.memory.sample.received.writes.length, 0)
  }
  for (const method of ['listApps', 'listWindows']) {
    const trial = offline('S', 'clear', (exec, value) => {
      if (exec.arguments.method === method) value[0][method === 'listApps' ? 'id' : 'windowId'] = 'wrong'
    })
    const outcome = await runCard(trial.options)
    assert.equal(outcome.verified, false)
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
