import assert from 'node:assert/strict'
import { basename, dirname, join, resolve } from 'node:path'
import { plusExe, plusPatch } from '../host/plus.mjs'

const positive = n => assert.ok(Number.isSafeInteger(n) && n > 0)
const decimal = s => assert.match(s, /^[1-9][0-9]*$/)

export function checkSubject(s) {
  assert.match(s.id, /^rc4-[0-9a-f]{8}-[0-9a-f]{4}$/)
  assert.match(s.aumid, /^Dsh\.Cua\.Uwp\.rc4-[0-9a-f]{8}-[0-9a-f]{4}_[a-z0-9]{13}!App$/)
  assert.ok(s.aumid.startsWith(`Dsh.Cua.Uwp.${s.id}_`))
  positive(s.pid); positive(s.sid); decimal(s.start)
}

export function checkGuest({ id, receipt, target }, { env, argv, scene }) {
  assert.ok(target && env.COMPUTERNAME === 'DSH-CUA-WIN11' && env.DSH_CUA_ENV === 'vm' &&
    env.DSH_CUA_VARIANT === id && receipt.id === id && receipt.provider?.server &&
    env.DSH_CUA_ALLOW_INPUT === undefined && env.DSH_CUA_ALLOW_LOCKED === undefined, 'isolated UWP guest required')
  const { subject } = target
  checkSubject(subject)
  assert.equal(subject.id, id)
  assert.equal(subject.sid, receipt.session.sid)

  // guest.mjs verifies the original LOCALAPPDATA/id and archive before remapping home.
  // Bind both loaded scripts to that same raw run, never to a target-supplied path.
  const root = resolve(dirname(scene), '../../..')
  assert.equal(basename(root), id)
  assert.ok(!/[<>]/.test(root) && scene === join(root, 'bench/rc4/uwp/scene.mjs'))
  assert.ok(receipt.scratch === root && argv[1] === join(root, 'bench/rc4/host/guest.mjs'))
  assert.equal(argv.length, 4)
  assert.equal(argv[2], id)
  assert.match(receipt.archive, /^[0-9a-f]{64}$/)
  assert.equal(argv[3], receipt.archive)
  assert.equal(receipt.machine, env.COMPUTERNAME)
  assert.equal(receipt.feature, 'plus-uwp')
  assert.equal(receipt.launch.profile, 'cua-mcp')
  assert.ok(receipt.launch.dshExe === join(root, 'DeepSeek Harness.exe'))
  const plus = join(root, 'plus')
  assert.ok(env.DSH_CUA_PLUS_DIR === plus && env.DSH_CUA_PATCH === join(plus, plusPatch))
  assert.ok(receipt.launch.patch === env.DSH_CUA_PATCH)
  const { server } = receipt.provider
  assert.ok(server.server === true && server.path === join(plus, plusExe))

  const home = join(root, 'home')
  assert.ok(env.DSH_INSTALL_ROOT === root && receipt.launch.home === home)
  for (const key of ['DSH_HOME', 'DSH_CUA_HOME', 'HOME', 'USERPROFILE']) assert.ok(env[key] === home, key)
  assert.ok(env.APPDATA === join(home, 'roaming'))
  assert.ok(env.LOCALAPPDATA === join(home, 'local'))
  return subject
}

// Compare independent observations with the request interval, never with the time the report was read.
export function checkInterval({ before, begin, end, after }, subject) {
  checkSubject(subject)
  checkCore(before, subject); checkCore(after, subject)
  assert.equal(before.hwnd, after.hwnd)
  assert.equal(before.thread, after.thread)
  positive(begin); positive(end)
  assert.ok(before.tick <= begin && begin < end && end <= after.tick, 'no bracket around the live request')
}

function checkCore(sample, subject) {
  for (const key of ['id', 'aumid', 'pid', 'sid', 'start']) assert.equal(sample[key], subject[key], key)
  assert.equal(sample.className, 'Windows.UI.Core.CoreWindow')
  decimal(sample.hwnd); positive(sample.thread); positive(sample.tick)
  assert.equal(sample.root, sample.hwnd)
  assert.equal(sample.visible, true)
  assert.equal(sample.tool, false)
  positive(sample.width); positive(sample.height)
}

// UWP logs FILETIME, witness and driver log UTC milliseconds on the same guest.
function checkLifecycle(lines, { before, after }, requireVisible = false) {
  const ticks = ms => 116444736000000000n + BigInt(ms) * 10000n
  const events = lines.map(line => {
    const [, stamp, pid, tid, phase] = /^([0-9]{18}) ([1-9][0-9]*) ([1-9][0-9]*) ([a-z-]+)$/.exec(line) ?? []
    assert.equal(Number(pid), before.pid, 'invalid or unrelated fixture event')
    return { time: BigInt(stamp), thread: Number(tid), phase }
  })
  const sole = phase => {
    const matches = events.filter(e => e.phase === phase)
    assert.equal(matches.length, 1, phase)
    return matches[0]
  }
  const main = sole('main-window'), create = sole('create-view')
  const second = sole('second-window'), active = sole('second-activated')
  assert.equal(main.thread, create.thread)
  assert.notEqual(main.thread, before.thread)
  assert.equal(second.thread, before.thread)
  assert.equal(active.thread, before.thread)
  assert.ok(main.time <= create.time && create.time <= second.time && second.time <= active.time)
  assert.ok(active.time <= ticks(before.tick))
  if (requireVisible) assert.ok(events.some(e => e.thread === before.thread && e.phase === 'visible' &&
    e.time >= second.time && e.time <= ticks(before.tick)), 'missing secondary visibility event')
  for (const event of events) {
    if (event.time >= ticks(after.tick + 1)) continue
    assert.ok(!['request-host', 'closed'].includes(event.phase), event.phase)
    if (event.thread === before.thread && event.time >= (requireVisible ? second : active).time) assert.notEqual(event.phase, 'hidden')
  }
}

function selection({ windows, selected, tree }, title) {
  assert.equal(windows.length, 1, 'expected exactly the retained test window')
  const [win] = windows
  assert.equal(win.title, title)
  assert.equal(win.isOnScreen, true)
  assert.equal(typeof win.windowId, 'string')
  assert.ok(win.windowId.length > 0)
  assert.equal(selected, win.windowId)
  assert.ok(tree.split('\n')[0].includes(title), 'missing title in UIA root')
}

// Compare the clean helper inputs with the two untouched blobs from the pinned Git export.
const auditedTrees = {
  c977f18200e6b9d22db5dee908d6b96e694e3f06: {
    backendRevision: '7cc40ad1df02a3c6305cb5eb20ca5eb8759b9fb9',
    windows: 'c5ea16fe35897725cd20072088bd069180a15fdf03a037582b53bff6f771d2fe',
  },
  '16f5be8a10cfad47087fb2852165b6180fa70421': {
    backendRevision: null,
    windows: '8442e43f5ec9fa64675141e44f791f0dcedbc5130f60c8b89b7c6d30a91cd99d',
  },
}

export function checkSource({ build, probe }) {
  const source = 'upstream/computer-use/cua-windows/native/entry/'
  const pin = auditedTrees[probe.nativeTree]
  assert.ok(pin, 'unrecognized native tree')
  assert.match(build.driverRevision, /^[0-9a-f]{40}$/)
  if (pin.backendRevision) assert.equal(build.backendRevision, pin.backendRevision)
  else assert.equal(build.backendRevision, build.driverRevision)
  assert.equal(build.probe, undefined, 'the public provider must be uninstrumented')
  assert.equal(build.inputs[source + 'Windows.cs'], pin.windows)
  assert.equal(build.inputs[source + 'DesktopWindows.cs'], '99016ce32194d816f21fdd8f5934ff0f3a87395d8e99b3929fca4a15d03e8ecc')
  assert.match(probe.exe, /^[0-9a-f]{64}$/)
  assert.match(probe.witness, /^[0-9a-f]{64}$/)
  assert.notEqual(probe.witness, probe.exe)
  assert.equal(probe.windows, build.inputs[source + 'Windows.cs'])
  assert.equal(probe.original, build.inputs[source + 'DesktopWindows.cs'])
  assert.equal(probe.instrumented, '23db39abb31e12bedd890a9fcca38fcecd50473caa6bd542ae6290c74063b820')
  assert.equal(probe.backendRevision, build.backendRevision)
  assert.equal(probe.driverRevision, build.driverRevision)
  assert.equal(probe.insertions, 1)
}

function checkNative(p, subject, measured) {
  checkSource(measured)
  assert.deepEqual(p.subject, subject)
  assert.deepEqual(p.grants, ['accept', 'accept'])
  const { armed, resolved, ended } = p.native
  for (const key of ['backendRevision', 'driverRevision', 'nativeTree', 'insertions', 'exe']) {
    assert.equal(armed[key], measured.probe[key], key)
  }

  // The second, process-scoped watch must span BOTH independent witness reads.
  const { before, after, end } = p.interval
  const distinct = new Set([subject.pid, p.frame.pid, p.form.pid])
  for (const [exe, samples] of [[measured.probe.witness, [p.frame, before, after]],
    [measured.probe.exe, [armed.sample, resolved.before, resolved.after, ended.sample]]]) {
    const { observer } = samples[0]
    positive(observer.pid); decimal(observer.start)
    assert.equal(observer.sid, subject.sid)
    assert.equal(observer.exe, exe)
    for (const s of samples) assert.deepEqual(s.observer, observer)
    distinct.add(observer.pid)
  }
  assert.equal(distinct.size, 5, 'expected independent, distinct target and observer processes')
  const outer = { ...p.interval, before: armed.sample, after: ended.sample }
  checkInterval(outer, subject)
  checkCore(resolved.before, subject); checkCore(resolved.after, subject)
  for (const s of [armed.sample, before, resolved.before, resolved.after, after, ended.sample]) {
    assert.equal(s.cloaked, 0)
    assert.equal(s.hwnd, before.hwnd)
    assert.equal(s.thread, before.thread)
  }
  assert.ok(armed.sample.tick <= before.tick && end <= resolved.before.tick &&
    resolved.after.tick <= after.tick && after.tick <= ended.sample.tick)
  assert.equal(ended.unhooked, true)
  assert.deepEqual(ended.events, [])
  checkLifecycle(p.lifecycle, outer, true)

  assert.equal(resolved.cacheBefore, 0)
  assert.equal(resolved.cacheAfter, 0)
  assert.equal(resolved.code, 'WINDOW_CHANGED')
  assert.equal(resolved.message, 'Select a current window from getWindows')
  assert.ok(Array.isArray(resolved.trace) && resolved.trace.length === 1)
  const [hit] = resolved.trace
  for (const key of ['hwnd', 'thread', 'pid', 'sid', 'className']) assert.equal(hit[key], before[key], key)
  positive(hit.tick)
  assert.ok(resolved.before.tick <= hit.tick && hit.tick <= resolved.after.tick)
}

// Legacy observations remain partial. A native result must be checked against independent build data.
export function checkObservation(p, subject, measured) {
  if ('native' in p) assert.ok(measured, 'native evidence requires the measured backend')
  checkInterval(p.interval, subject)
  checkLifecycle(p.lifecycle, p.interval)
  assert.equal(p.appId, subject.aumid)
  const { frame, form } = p
  assert.equal(frame.className, 'ApplicationFrameWindow')
  assert.equal(frame.image, 'ApplicationFrameHost.exe')
  assert.equal(frame.sid, subject.sid)
  positive(frame.pid); decimal(frame.start); decimal(frame.hwnd)
  assert.notEqual(frame.pid, subject.pid)
  assert.equal(frame.childPid, subject.pid)
  assert.equal(frame.childStart, subject.start)
  assert.equal(frame.root, frame.hwnd)
  assert.notEqual(frame.hwnd, p.interval.before.hwnd)
  assert.equal(frame.title, `UWP ${subject.id}`)
  selection(p, frame.title)
  // rc.4 Windows identity correlation for audit only, never pass a witness HWND to getWindow.
  assert.equal(p.selected, frame.hwnd)
  positive(form.pid)
  assert.notEqual(form.pid, subject.pid)
  assert.notEqual(form.selected, p.selected)
  assert.notEqual(form.selected, p.interval.before.hwnd)
  assert.match(form.title, /^dsh-cua forms [0-9a-f]{6}$/)
  selection(form, form.title)
  assert.ok(form.tree.includes('automationId="text1"'))
  assert.deepEqual(form.events.map(e => [e.field, e.via, e.value]), [
    ['ready', 'Shown', 'forms'],
  ])
  if (measured) {
    assert.equal(p.explicit, 'not-triggered')
    checkNative(p, subject, measured)
    return { enumeration: true, retained: true, explicit: 'not-triggered', nativeExplicit: 'uncached-class-rejection' }
  }
  return { enumeration: true, retained: true, explicit: 'unverified' }
}
