// Offline only. Exit non-zero for bad evidence or a product regression, never turn a red run green.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { basename, join, resolve, win32 } from 'node:path'
import { checkDoctor, checkProvider, version } from '../host/guard.mjs'
import { backendRevision, plusExe, plusPatch, payload, linkTools } from '../host/plus.mjs'
import { evaluate, keys } from './guard.mjs'

assert.equal(process.argv.length, 3, 'usage: node replay.mjs <evidence-dir>')
const dir = resolve(process.argv[2])
const read = file => JSON.parse(readFileSync(join(dir, file), 'utf8'))
const r = read('report.json')
const { images, ...g } = read('guest.json')
assert.deepEqual(g, r.guest)
assert.deepEqual(read('doctor.json'), r.doctor)
assert.equal(r.id, basename(dir))
assert.match(r.id, /^rc4-[a-f0-9]{8}-[a-f0-9]{4}$/)
assert.equal(g.id, r.id)
assert.equal(r.feature, 'plus-keyboard')
assert.equal(g.feature, r.feature)
assert.equal(g.error, undefined)
assert.equal(r.readOnlyMapping, true)
assert.match(r.revision, /^[a-f0-9]{40}$/)
assert.equal(g.revision, r.revision)
assert.match(r.archive, /^[a-f0-9]{64}$/)
assert.equal(g.archive, r.archive)
assert.deepEqual(g.runtime, r.runtime)
assert.equal(r.runtime.dsh, version)
assert.equal(r.runtime.provider, version)
assert.equal(g.dsh, version)
assert.deepEqual(g.build, r.build)
assert.deepEqual(g.linkTools, linkTools)
assert.deepEqual(r.linkTools, linkTools)
assert.equal(g.linkConfig.offline, 'true')
assert.equal(g.linkConfig.notifier, 'false')
assert.equal(g.linkConfig.ignoreScripts, 'true')
for (const key of ['cache', 'store']) assert.equal(win32.normalize(g.linkConfig[key]), win32.join(g.launch.home, key))
assert.equal(r.build.backendRevision, backendRevision)
assert.equal(r.build.driverRevision, r.revision)
assert.deepEqual(Object.keys(r.build.files).sort(), [...payload].sort())
for (const [name, digest] of Object.entries({ [plusExe]: r.build.exe, 'lib/windows.js': r.build.js, [plusPatch]: r.build.patch })) {
  assert.match(digest, /^[a-f0-9]{64}$/)
  assert.equal(r.build.files[name], digest)
}
assert.ok(r.hostCleaned && r.cleanup.cleaned && !r.cleanupError && r.cleanup.id === r.id)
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
const expectedPatch = win32.join(root, 'plus', plusPatch)
assert.equal(g.launch.patch, expectedPatch)
const fixture = win32.join(root, 'bench/tmp/bin/dsh-cua-fixture.exe')
assert.deepEqual(g.launch.allowed, [fixture])
assert.deepEqual(g.grants, ['accept'])
const expected = win32.join(root, 'plus', plusExe)
assert.equal(g.samples.length, 25)
for (const [i, p] of g.samples.entries()) {
  assert.deepEqual(checkProvider(p, expected, expectedPatch), g.provider.server)
  assert.ok(p.hosts.every(h => h.path === g.launch.dshExe && (!h.patch || h.patchMatched)))
  assert.deepEqual(p.hosts.filter(h => h.profile), [g.provider.host])
  assert.equal(g.provider.host.patch, true)
  assert.deepEqual(p.foreign, [])
  const withFixture = i !== 0 && i !== g.samples.length - 1
  assert.deepEqual(p.fixtures, withFixture ? [{ ProcessId: g.keyboard.pid, ExecutablePath: fixture }] : [])
}
for (const name of ['text1', 'text2', 'explicit', 'after']) {
  const image = readFileSync(join(dir, `${name}.png`))
  assert.deepEqual(image, Buffer.from(images[name], 'base64'))
  assert.equal(image.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  assert.ok(image.readUInt32BE(16) && image.readUInt32BE(20))
}
const verdict = evaluate(g.keyboard)
assert.deepEqual(verdict, r.verdict)
assert.deepEqual(verdict, g.keyboard.verdict)
const ok = Object.values(verdict).every(Boolean)
assert.equal(r.ok, ok)
assert.equal(g.ok, ok)
console.log('Machine evidence verified; inspect the four PNGs separately:', r.id, r.revision)
console.log(keys(g.keyboard.events), verdict)
assert.ok(ok, 'keyboard regression')
