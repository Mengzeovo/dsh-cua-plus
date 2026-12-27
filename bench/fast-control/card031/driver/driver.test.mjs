import assert from 'node:assert/strict'
import { win32 } from 'node:path'
import test from 'node:test'
import { helper } from '../../../rc4/host/guard.mjs'
import { runInNewContext } from 'node:vm'
import { createFormRunner } from '../../../../fast-control/forms/task.mjs'
import { windowFixture } from '../../forms-host/window.mjs'
import { judgeReceipt } from '../receipt.mjs'
import { driveCard, verifyProvider } from './driver.mjs'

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
          : await runInNewContext(`(async () => {${args.code}})()`, { card031: { app: bound, win }, setTimeout, performance })
        return { results: [{ callId: call.id, result: { isError: false, value } }] }
      },
    },
  }
  const run = () => driveCard({ ctx, agent, signal: controller.signal, target: card, pins, doctor, sample: async () => structuredClone(sample) })
  return { calls, run, sample, memory, ctx, controller, finish(observations) {
    event('closed', { receipt: done })
    return judgeReceipt({ ...card, events, observations })
  } }
}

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
