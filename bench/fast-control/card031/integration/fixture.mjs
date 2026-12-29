import { windowFixture } from '../../forms-host/window.mjs'
// Synthetic process and window identities. Not loaded by the VM entry.
import { win32 } from 'node:path'
import { helper } from '../../../rc4/host/guard.mjs'

const target = { taskId: 'ea123', pid: 705, scenario: 'clear', appHandle: 'app031', windowId: '123' }
const desktop = { sessionFlags: 1, locked: false, logonUI: false, idleMs: 2100 }
const doctor = { machine: 'DSH-CUA-WIN11', feature: 'doctor', ready: true, desktop,
  session: { vm: 'VMware', sid: 1, shell: true, busy: [] } }

function fixture(side, taskId = target.taskId, revision = 'a'.repeat(40)) {
  const root = 'C:\\Lab\\card031-' + taskId
  const plus = side === 'P'
  const patch = plus ? win32.join(root, 'plus/dev/cua-mcp.patch.yml') : null
  const server = { path: win32.join(root, plus ? 'plus/native/bin/win-x64/dsh-cua-windows.exe' : helper),
    server: true, pid: 506, start: '666001' }
  const host = { path: win32.join(root, 'DeepSeek Harness.exe'), pid: 404, start: '555000', profile: true,
    patch: plus, patchMatched: plus }
  const files = { archive: '1'.repeat(64), target: '2'.repeat(64), exe: '3'.repeat(64), js: '4'.repeat(64),
    protocol: '5'.repeat(64), patch: plus ? '6'.repeat(64) : null }
  const pins = { root, side, revision, files }
  const sample = { ...structuredClone(pins), dsh: '0.4.0-rc.1', patch, desktop, platform: 'windows', sessionLocked: false,
    methods: ['getState', 'setValue', 'invoke', 'screenshot'], systemInput: false, foreign: [], hosts: [host],
    helpers: [server], home: win32.join(root, 'home'), fixtures: [{ ProcessId: 705, ExecutablePath: win32.join(root, 'Card031.exe') }] }
  return { pins, sample, host, server }
}

export { desktop, doctor, fixture, target }

export function virtualCard(side, scenario, taskId = target.taskId, revision) {
  const { sample, pins } = fixture(side, taskId, revision)
  const { root } = pins
  const card = { ...target, scenario, taskId }
  const events = [], state = { 编号: '', 备注: '', 标题: '' }
  const done = 'OK-R031-' + taskId
  const title = 'Card031-' + taskId
  function event(kind, extra = {}) {
    events.push({ ...card, kind, seq: events.length + 1, at: events.length * 3000, fields: { ...state }, receipt: null, ...extra })
  }
  event('shown', scenario === 'clear' ? {} : { fields: { ...state, 标题: null } })
  if (scenario === 'clear') event('ready')
  let snapshot, reads = 0
  const memory = windowFixture({ args: { ...card, extraFields: true, receipt: done } }, (kind, data) => {
    if (kind === 'write') { state[data.field] = data.value; event(kind, data) }
    if (kind === 'confirm') event(kind, data)
    if (kind === 'receipt') event(kind, { ...data, receipt: data.value })
  })
  const lease = side === 'S' ? memory.bridge.arm() : null
  const appId = win32.join(root, 'Card031.exe')
  const launch = { taskId: card.taskId, scenario, pid: card.pid, start: '501234', windowId: card.windowId }
  const caps = { platform: 'windows', sessionLocked: false, systemInput: false, methods: sample.methods }
  const live = { ...sample, card: { ...launch, title, path: appId }, sid: 1 }
  const probe = {
    desktop: async () => desktop, observe: () => structuredClone(live),
    // Synthetic clock: 0 at the business edge, 3000 at ready. Reads still model visibility, not elapsed time.
    startDelay() { event('ready', { delayStartedAt: 0 }) },
    close() {
      event('closed', { receipt: memory.sample.received.receipt })
      live.fixtures = []; live.card = null
      return { pid: card.pid, start: launch.start, windowId: card.windowId, exitCode: 0 }
    },
    read: () => events.map(e => JSON.stringify(e) + '\r\n').join(''),
  }
  function receive(method, params) {
    if (side === 'S' && method !== 'getState' && params.snapshotId !== snapshot) throw new Error('Stale snapshot')
    const raw = method === 'getState' || side === 'P' ? params : { ...params, snapshotId: `fast:${lease.guardId}:${snapshot}` }
    const value = memory.receive({ method, params: raw })
    if (method === 'getState') {
      snapshot = value.snapshotId; reads++
      value.windows[0].title = title
      value.tree = value.tree.replace('PRIVATE_TREE', title)
      if (scenario === 'delayed' && reads <= 2) value.tree = value.tree.split('\n').filter(l => !l.includes('标题')).join('\n')
    }
    return value
  }
  return { sample, pins, card, launch, probe, events, event, done, memory, live, receive, appId, caps,
    get reads() { return reads } }
}
