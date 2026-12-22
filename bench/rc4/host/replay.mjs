// Read-only replay. Mutate copies only; none of these cases send input or start a VM.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { basename, join, resolve, win32 } from 'node:path'
import { checkDesktop, checkDoctor, checkNative, checkProvider, helper, version } from './guard.mjs'

assert.equal(process.argv.length, 3, 'usage: node replay.mjs <evidence-dir>')
const dir = resolve(process.argv[2])
const read = file => JSON.parse(readFileSync(join(dir, file), 'utf8'))
const r = read('report.json')
const { png, ...g } = read('guest.json')
assert.deepEqual(g, r.guest)
assert.deepEqual(read('doctor.json'), r.doctor)
assert.equal(r.id, basename(dir))
assert.match(r.id, /^rc4-[a-f0-9]{8}-[a-f0-9]{4}$/)
assert.equal(r.feature, 'builtin-native')
assert.ok(r.ok === true && g.ok === true && !r.error && !g.error && r.readOnlyMapping === true)
assert.equal(g.id, r.id)
assert.match(r.revision, /^[a-f0-9]{40}$/)
assert.equal(g.revision, r.revision)
assert.match(r.archive, /^[a-f0-9]{64}$/)
assert.equal(g.archive, r.archive)
assert.deepEqual(g.runtime, r.runtime)
assert.equal(r.runtime.dsh, version)
assert.equal(r.runtime.provider, version)
assert.equal(g.dsh, version)
for (const field of ['asar', 'js', 'exe', 'electronExe']) assert.match(r.runtime[field], /^[a-f0-9]{64}$/)
assert.ok(r.hostCleaned === true && r.cleanup.cleaned === true && !r.cleanupError && r.cleanup.id === r.id)
assert.deepEqual(r.cleanup.remaining, [])
assert.deepEqual(r.cleanup.before, r.cleanup.after)
assert.equal(r.cleanup.before.length, 3)
checkDoctor(r.doctor)
assert.equal(g.machine, r.doctor.machine)
for (const [session, desktop] of [[g.session, g.desktop], [g.finalSession, g.end]]) {
  checkDoctor({ ...r.doctor, session, desktop })
  assert.equal(session.sid, r.doctor.session.sid)
}
const root = g.scratch
assert.equal(win32.basename(root), r.id)
assert.equal(g.launch.home, win32.join(root, 'home'))
assert.equal(g.launch.dshExe, win32.join(root, 'DeepSeek Harness.exe'))
assert.equal(g.launch.profile, 'cua-mcp')
assert.equal(g.launch.patch, null)
const fixture = win32.join(root, 'bench/tmp/bin/dsh-cua-fixture.exe')
assert.deepEqual(g.launch.allowed, [fixture])
assert.deepEqual(g.grants, ['accept'])
const expected = win32.join(root, helper)
assert.equal(g.samples.length, 8)
for (const [i, p] of g.samples.entries()) {
  assert.deepEqual(checkProvider(p, expected), g.provider.server)
  assert.ok(p.hosts.every(h => h.path === g.launch.dshExe && h.patch === false))
  assert.deepEqual(p.hosts.filter(h => h.profile), [g.provider.host])
  assert.deepEqual(p.foreign, [])
  const withFixture = i !== 0 && i !== g.samples.length - 1
  assert.deepEqual(p.fixtures, withFixture ? [{ ProcessId: g.native.pid, ExecutablePath: fixture }] : [])
}
checkNative(g.native, r.id)
assert.equal(g.native.title, g.native.window.title)
assert.ok(g.native.before.startsWith(`- [42/${g.native.window.windowId}] Window `))
assert.deepEqual(g.native.actions.map(a => [a.control, a.method, a.result.dispatched]), [
  ['text1', 'setValue', true], ['button1', 'invoke', true],
])
const image = readFileSync(join(dir, 'native.png'))
assert.deepEqual(image, Buffer.from(png, 'base64'))
assert.equal(image.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
assert.ok(image.length > 24 && r.image.width > 0 && r.image.height > 0)
assert.deepEqual(r.image, { width: image.readUInt32BE(16), height: image.readUInt32BE(20), bytes: image.length })
console.log('Verified machine evidence; inspect the PNG separately:', r.id, r.revision)

const reject = (name, check) => {
  assert.throws(check, { name: 'AssertionError' })
  console.log('REJECT', name)
}
for (const [field, value] of [['locked', true], ['locked', null], ['sessionFlags', -1], ['idleMs', 1999]]) {
  reject(`desktop.${field}=${value}`, () => checkDesktop({ ...r.doctor.desktop, [field]: value }))
}
const p = g.samples[0]
for (const [name, change] of Object.entries({
  wrongHost: { dsh: '0.3.0-rc.2' }, resourceOnly: { dsh: '0.3.0.0' }, plusPatch: { patch: 'plus.yml' },
  locked: { sessionLocked: true }, unknown: { sessionLocked: null }, systemInput: { systemInput: true },
  wrongProcess: { helpers: p.helpers.map(h => ({ ...h, path: win32.join('C:/DeepseekHarness', helper) })) },
  twoServers: { helpers: [...p.helpers, { ...g.provider.server, pid: 1 }] },
})) reject(name, () => checkProvider({ ...p, ...change }, expected))
reject('duplicateClick', () => checkNative({ ...g.native, events: [...g.native.events, g.native.events.at(-1)] }, r.id))
