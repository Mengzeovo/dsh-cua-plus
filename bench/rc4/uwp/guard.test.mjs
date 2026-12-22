// Synthetic records exercise only the offline verifier. They are not lab evidence.
import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { offlineEnv, plusExe, plusPatch } from '../host/plus.mjs'
import { checkGuest, checkInterval, checkObservation } from './guard.mjs'

const id = 'rc4-abcdef01-2345'
const subject = { id, aumid: `Dsh.Cua.Uwp.${id}_abcdefghijklm!App`, pid: 36, start: '133700000000000000', sid: 2 }
const sample = { ...subject, hwnd: '91340', thread: 301, root: '91340', className: 'Windows.UI.Core.CoreWindow',
  visible: true, tool: false, width: 240, height: 180 }
const interval = { before: { ...sample, tick: 2001 }, after: { ...sample, tick: 2010 },
  begin: 2002, end: 2009 }

test('must see the same eligible top-level CoreWindow bracketing enumeration', () => {
  checkInterval(interval, subject)
  for (const change of [{ root: '345' }, { hwnd: '456', root: '456' }, { start: '133700000000000001' },
    { pid: 99 }, { sid: 1 }, { thread: 3 }, { aumid: subject.aumid.toLowerCase() }, { className: 'ApplicationFrameWindow' },
    { visible: false }, { tool: true }, { width: 0 }, { height: 0 }, { tick: 2008 }, { tick: null }]) {
    assert.throws(() => checkInterval({ ...interval, after: { ...interval.after, ...change } }, subject))
  }
  assert.throws(() => checkInterval({ ...interval, before: null }, subject))
  assert.throws(() => checkInterval({ ...interval, end: 2002 }, subject))
})

const title = `UWP ${id}`
const frame = { windowId: '731', title, isOnScreen: true }
const form = { windowId: '842', title: 'dsh-cua forms abcdef', isOnScreen: true }
const proof = {
  lifecycle: [
    '116444736010000000 36 101 main-window',
    '116444736015000000 36 101 create-view',
    '116444736016000000 36 301 second-window',
    '116444736017000000 36 301 second-activated',
  ],
  interval, appId: subject.aumid, windows: [frame],
  frame: { hwnd: '731', pid: 70, start: '133700000000000010', sid: 2, className: 'ApplicationFrameWindow',
    image: 'ApplicationFrameHost.exe', childPid: subject.pid, childStart: subject.start, title, root: '731' },
  selected: frame.windowId, tree: `- [1] Window "${title}"`,
  form: { pid: 25, title: form.title, selected: form.windowId, windows: [form],
    events: [{ field: 'ready', via: 'Shown', value: 'forms' }],
    tree: `- [2] Window "${form.title}"\n  - [3] Edit automationId="text1"` },
}
test('partial observations never stand in for explicit CoreWindow rejection', () => {
  assert.deepEqual(checkObservation(proof, subject), { enumeration: true, retained: true, explicit: 'unverified' })
})
test('layered request cannot accept a bare error in place of class evidence', () => {
  const partial = { ...proof, native: { code: 'WINDOW_CHANGED' } }
  assert.throws(() => checkObservation(partial, subject), /native evidence requires the measured backend/)
})
for (const [name, change] of Object.entries({
  'missing app log': { lifecycle: [] },
  'wrong thread': { lifecycle: proof.lifecycle.map(line => line.replace('301', '201')) },
  'already closed': { lifecycle: [...proof.lifecycle, '116444736020030000 36 301 closed'] },
  'already hidden': { lifecycle: [...proof.lifecycle, '116444736020030000 36 301 hidden'] },
  'host requested too early': { lifecycle: [...proof.lifecycle, '116444736020070000 36 101 request-host'] },
  'no frame': { windows: [] }, 'extra window': { windows: [frame, { windowId: '91340' }] },
  'other app': { appId: 'other' }, 'other run': { frame: { ...proof.frame, title: 'old' } },
  'different frame': { frame: { ...proof.frame, hwnd: '33' } },
  'wrong frame owner': { frame: { ...proof.frame, childPid: 17 } },
  'old process': { frame: { ...proof.frame, childStart: '10000' } },
  'missing selection': { selected: null }, 'no tree': { tree: '' },
  'missing WinForms': { form: { ...proof.form, windows: [] } },
  'wrong WinForms': { form: { ...proof.form, selected: '244' } },
  'no form events': { form: { ...proof.form, events: [] } },
})) test('reject ' + name, () => assert.throws(() => checkObservation({ ...proof, ...change }, subject)))

test('the partial observer cannot run standalone or on the host', async () => {
  const { observe } = await import('./scene.mjs')
  await assert.rejects(observe({ id, receipt: {} }), /isolated UWP guest required/)
})

// Offline inputs only. Never change process.env or run guest.mjs.
function guest(root = resolve('X:/Lab/AppData/Local', id)) {
  const home = join(root, 'home')
  const machine = 'DSH-CUA-WIN11'
  const archive = 'a'.repeat(64)
  const patch = join(root, 'plus', plusPatch)
  const receipt = { id, machine, archive, scratch: root, feature: 'plus-uwp', session: { sid: subject.sid },
    launch: { home, patch, profile: 'cua-mcp', dshExe: join(root, 'DeepSeek Harness.exe') },
    provider: { server: { server: true, path: join(root, 'plus', plusExe) } } }
  const env = { COMPUTERNAME: machine, DSH_CUA_ENV: 'vm', DSH_CUA_VARIANT: id, DSH_INSTALL_ROOT: root,
    DSH_HOME: home, DSH_CUA_HOME: home, DSH_CUA_PLUS_DIR: join(root, 'plus'), DSH_CUA_PATCH: patch, ...offlineEnv(home) }
  const argv = ['node', join(root, 'bench/rc4/host/guest.mjs'), id, archive]
  return [{ id, receipt, target: { subject } }, { env, argv, scene: join(root, 'bench/rc4/uwp/scene.mjs') }]
}

test('accept the controller run after Plus remaps LOCALAPPDATA under its isolated home', () => {
  assert.equal(checkGuest(...guest()), subject)
})

test('reject the original LOCALAPPDATA inherited before Plus isolation', () => {
  const [run, context] = guest()
  context.env.LOCALAPPDATA = resolve(run.receipt.scratch, '..')
  assert.throws(() => checkGuest(run, context), { code: 'ERR_ASSERTION' })
})

const stale = 'rc4-00000000-1234'
for (const [name, change] of Object.entries({
  'wrong run directory': (_, c) => { c.scene = c.scene.replace(id, stale) },
  'wrong scene under the right root': (_, c) => { c.scene = c.scene.replace('uwp', 'other') },
  'another entry script': (_, c) => { c.argv[1] = c.scene },
  'extra controller argument': (_, c) => { c.argv.push('extra') },
  'empty input override': (_, c) => { c.env.DSH_CUA_ALLOW_INPUT = '' },
  'empty lock override': (_, c) => { c.env.DSH_CUA_ALLOW_LOCKED = '' },
  'stale controller ID': (_, c) => { c.argv[2] = stale },
  'other archive': (_, c) => { c.argv[3] = 'b'.repeat(64) },
  'wrong receipt ID': r => { r.id = stale },
  'different machine': r => { r.machine = 'OTHER' },
  'different session': r => { r.session.sid++ },
  'unrelated mode': r => { r.feature = 'plus-keyboard' },
  'scratch prefix collision': r => { r.scratch += '-other' },
  'other launch home': r => { r.launch.home += '-other' },
  'other host executable': r => { r.launch.dshExe += '.old' },
  'other profile': r => { r.launch.profile = 'other' },
  'other launch patch': r => { r.launch.patch += '.old' },
  'no provider': r => { delete r.provider },
  'proxy only': r => { r.provider.server.server = false },
  'other backend path': r => { r.provider.server.path += '.old' },
})) test('reject guest with ' + name, () => {
  const [run, context] = guest()
  change(run.receipt, context)
  assert.throws(() => checkGuest(run, context), { code: 'ERR_ASSERTION' })
})

for (const key of ['COMPUTERNAME', 'DSH_CUA_ENV', 'DSH_CUA_VARIANT', 'DSH_CUA_ALLOW_INPUT', 'DSH_CUA_ALLOW_LOCKED',
  'DSH_INSTALL_ROOT', 'DSH_HOME', 'DSH_CUA_HOME', 'HOME', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA',
  'DSH_CUA_PLUS_DIR', 'DSH_CUA_PATCH']) test('reject guest with mismatched ' + key, () => {
  const [run, context] = guest()
  context.env[key] = key in context.env ? context.env[key] + '-other' : '1'
  assert.throws(() => checkGuest(run, context), { code: 'ERR_ASSERTION' })
})

test('neither directory names nor internally consistent replay paths identify the loaded guest', () => {
  const [, actual] = guest()
  const [run, copied] = guest(resolve('X:/other', id))
  assert.throws(() => checkGuest(run, { ...copied, scene: actual.scene }), { code: 'ERR_ASSERTION' })
  assert.throws(() => checkGuest(run, { ...copied, argv: actual.argv }), { code: 'ERR_ASSERTION' })
  for (const root of [resolve('X:/Lab/<REDACTED>', id), resolve('X:/Lab', stale), id]) {
    assert.throws(() => checkGuest(...guest(root)), { code: 'ERR_ASSERTION' })
  }
})

// Isolated unit data only; never serialized as a run or submitted to a provider.
function layered() {
  const backendRevision = '7cc40ad1df02a3c6305cb5eb20ca5eb8759b9fb9'
  const driverRevision = '1'.repeat(40)
  const source = 'upstream/computer-use/cua-windows/native/entry/'
  // Uninstrumented buildPlus export (03, rc4-baca8486-2ae2); byte hashes, not normalized text.
  const build = { backendRevision, driverRevision, inputs: {
    [source + 'Windows.cs']: 'c5ea16fe35897725cd20072088bd069180a15fdf03a037582b53bff6f771d2fe',
    [source + 'DesktopWindows.cs']: '99016ce32194d816f21fdd8f5934ff0f3a87395d8e99b3929fca4a15d03e8ecc',
  } }
  const probe = { backendRevision, driverRevision, nativeTree: 'c977f18200e6b9d22db5dee908d6b96e694e3f06',
    original: build.inputs[source + 'DesktopWindows.cs'], windows: build.inputs[source + 'Windows.cs'],
    instrumented: '23db39abb31e12bedd890a9fcca38fcecd50473caa6bd542ae6290c74063b820',
    insertions: 1, exe: '2'.repeat(64), witness: '5'.repeat(64) }
  const p = structuredClone(proof)
  p.subject = { ...subject }
  p.grants = ['accept', 'accept']
  p.lifecycle.push('116444736018000000 36 301 visible')
  p.explicit = 'not-triggered'
  const witness = { pid: 48, start: '133700000000000003', sid: 2, exe: probe.witness }
  const monitor = { pid: 49, start: '133700000000000005', sid: 2, exe: probe.exe }
  const at = (tick, observer = monitor) => ({ ...sample, tick, cloaked: 0, observer: { ...observer } })
  p.frame.observer = { ...witness }
  p.interval.before = at(2001, witness)
  p.interval.after = at(2015, witness)
  p.native = {
    armed: { ...probe, sample: at(2000) },
    resolved: { before: at(2010), after: at(2012), cacheBefore: 0, cacheAfter: 0,
      code: 'WINDOW_CHANGED', message: 'Select a current window from getWindows',
      trace: [{ hwnd: sample.hwnd, pid: sample.pid, thread: sample.thread, sid: sample.sid,
        className: sample.className, tick: 2011 }] },
    ended: { sample: at(2016), events: [], unhooked: true },
  }
  return { p, measured: { build, probe } }
}
test('separate native class rejection from untriggered public explicit resolution', () => {
  const { p, measured } = layered()
  assert.deepEqual(checkObservation(p, subject, measured), { enumeration: true, retained: true,
    explicit: 'not-triggered', nativeExplicit: 'uncached-class-rejection' })
  delete p.native
  assert.throws(() => checkObservation(p, subject, measured))
})

test('accept v0.2.2 merged native tree pin and reject mismatched tree, Windows.cs, or backend', () => {
  const { p, measured } = layered()
  const source = 'upstream/computer-use/cua-windows/native/entry/'
  const rev = '74540a34aeda356a28bcb969485e98c933713013'
  const winHash = '8442e43f5ec9fa64675141e44f791f0dcedbc5130f60c8b89b7c6d30a91cd99d'
  const tree = '16f5be8a10cfad47087fb2852165b6180fa70421'
  measured.build.backendRevision = measured.build.driverRevision = rev
  measured.build.inputs[source + 'Windows.cs'] = measured.probe.windows = winHash
  measured.probe.backendRevision = measured.probe.driverRevision = rev
  measured.probe.nativeTree = p.native.armed.nativeTree = tree
  p.native.armed.backendRevision = p.native.armed.driverRevision = rev
  assert.deepEqual(checkObservation(p, subject, measured), { enumeration: true, retained: true,
    explicit: 'not-triggered', nativeExplicit: 'uncached-class-rejection' })
  for (const mutate of [
    m => { m.build.inputs[source + 'Windows.cs'] = m.probe.windows = '0'.repeat(64) },
    m => { m.probe.nativeTree = '0'.repeat(40) },
    m => { m.build.backendRevision = m.probe.backendRevision = '1'.repeat(40) },
  ]) {
    const copy = structuredClone(measured)
    const pCopy = structuredClone(p)
    mutate(copy)
    assert.throws(() => checkObservation(pCopy, subject, copy))
  }
})

for (const [name, corrupt] of Object.entries({
  'different backend': ({ build }) => { build.backendRevision = build.driverRevision },
  'instrumented public provider': ({ build }) => { build.probe = {} },
  'missing measured source': ({ build }) => { build.inputs = {} },
  'subtree CRLF even on both sides': ({ build, probe }) => {
    const src = 'upstream/computer-use/cua-windows/native/entry/'
    build.inputs[src + 'Windows.cs'] = probe.windows = '9cf4de7ea55d59ca61e798b4f475484217b1a9d20caa7ed944c632562230deea'
    build.inputs[src + 'DesktopWindows.cs'] = probe.original = 'a423af80dd601e37522129a8aa13c755478557b5ec59730a3ea80fa5df0763ab'
    probe.instrumented = 'd5bc7905af6fdee70e3ead9dd0940afb327cedd648ef38a255d7774c92d0e2fe'
  },
  'different test build': ({ armed }) => { armed.driverRevision = '4'.repeat(40) },
  'unmeasured test process': ({ armed }) => { delete armed.exe },
  'unrelated probe image': ({ probe }) => { probe.exe = '3'.repeat(64) },
  'different original tree': ({ probe, armed }) => { probe.nativeTree = armed.nativeTree = '9'.repeat(40) },
  'multiple insertion points': ({ probe, armed }) => { probe.insertions = armed.insertions = 2 },
  'missing live interval': ({ p }) => { delete p.interval },
  'hidden then shown': ({ ended }) => { ended.events.push({ kind: 0x8003 }, { kind: 0x8002 }) },
  'destroyed and reused': ({ ended }) => { ended.events.push({ kind: 0x8001 }) },
  'reparented in between': ({ ended }) => { ended.events.push({ kind: 0x800f }) },
  'hook failure': ({ ended }) => { ended.unhooked = false },
  'no monitor': ({ p }) => { delete p.native.ended },
  'late monitor': ({ armed }) => { armed.sample.tick = 2003 },
  'early monitor end': ({ ended }) => { ended.sample.tick = 2013 },
  'no independent visible event': ({ p }) => { p.lifecycle.pop() },
  'hidden before monitor ends': ({ p }) => { p.lifecycle.push('116444736020160001 36 301 hidden') },
  'public path marked triggered': ({ p }) => { p.explicit = 'rejected' },
  'ordinary permission error': ({ resolved }) => { resolved.code = 'PERMISSION_DENIED' },
  'ownership error': ({ resolved }) => { resolved.message = 'The window does not belong to the authorized application; read fresh application state' },
  'cached target': ({ resolved }) => { resolved.cacheBefore = 1 },
  'resolved target': ({ resolved }) => { resolved.cacheAfter = 1 },
  'overlapping requests': ({ resolved }) => { resolved.before.tick = 2008 },
  'resolution outside witness bracket': ({ resolved }) => { resolved.after.tick = 2016 },
  'moved before Resolve': ({ resolved }) => { resolved.before.root = '1' },
  'hidden during Resolve': ({ resolved }) => { resolved.after.visible = false },
  'DWM cloak': ({ p }) => { p.interval.before.cloaked = 1 },
  'unreadable style': ({ resolved }) => { delete resolved.after.tool },
  'empty rectangle': ({ resolved }) => { resolved.after.width = 0 },
  'reused process': ({ resolved }) => { resolved.before.start = '1' },
  'different native handle': ({ resolved }) => { resolved.after.hwnd = resolved.after.root = '9' },
  'missing class branch': ({ resolved }) => { resolved.trace = [] },
  'multiple class reads': ({ resolved }) => { resolved.trace.push(resolved.trace[0]) },
  'unreadable class': ({ trace }) => { trace.className = '' },
  'other class target': ({ trace }) => { trace.hwnd = '77' },
  'other process': ({ trace }) => { trace.pid++ },
  'other session': ({ trace }) => { trace.sid++ },
  'other thread': ({ trace }) => { trace.thread++ },
  'class read outside Resolve': ({ trace }) => { trace.tick = 2013 },
  'public enumeration leak': ({ p }) => { p.windows.push({ windowId: sample.hwnd }) },
  'frame not readable': ({ p }) => { p.tree = '' },
  'missing control': ({ p }) => { delete p.form },
})) test('layered guard rejects ' + name, () => {
  const { p, measured } = layered()
  corrupt({ p, ...measured, ...p.native, trace: p.native.resolved.trace[0] })
  assert.throws(() => checkObservation(p, subject, measured))
})

for (const [name, change] of Object.entries({
  'unbound report identity': ({ p }) => { p.subject = { ...subject, sid: 9 } },
  'native image metadata without policy digest': ({ measured }) => { delete measured.probe.original },
  'different Resolve source': ({ measured }) => { measured.probe.windows = measured.probe.exe },
  'different inserted code': ({ measured }) => { measured.probe.instrumented = measured.probe.exe },
  'hide after creation before activation': ({ p }) => { p.lifecycle.push('116444736016900000 36 301 hidden') },
  'missing grants': ({ p }) => { delete p.grants },
  'denied grant': ({ p }) => { p.grants = ['accept', 'decline'] },
  'mismatched process creation time': ({ p }) => { p.frame.start = '0' },
})) test('require independent corroboration: ' + name, () => {
  const row = layered()
  change(row)
  assert.throws(() => checkObservation(row.p, subject, row.measured))
})

for (const [name, change] of Object.entries({
  'same process acting as witness and probe': ({ p }) => {
    for (const s of [p.frame, p.interval.before, p.interval.after]) s.observer.pid = p.native.armed.sample.observer.pid
  },
  'no independent witness': ({ p }) => { delete p.interval.before.observer },
  'restarted witness': ({ p }) => { p.frame.observer = { ...p.frame.observer, start: '5' } },
  'different witness binary': ({ measured }) => { measured.probe.witness = measured.probe.exe },
  'restarted monitor': ({ p }) => { p.native.ended.sample.observer = { ...p.native.ended.sample.observer, start: '6' } },
  'changed monitor session': ({ p }) => { p.native.resolved.before.observer = { ...p.native.resolved.before.observer, sid: 3 } },
  'unknown watcher': ({ p }) => { delete p.native.armed.sample.observer },
})) test('require independent, continuous observers: ' + name, () => {
  const row = layered()
  change(row)
  assert.throws(() => checkObservation(row.p, subject, row.measured))
})
