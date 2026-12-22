// Offline only. Exit non-zero for bad evidence or a product regression, never turn a red run green.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { basename, join, resolve, win32 } from 'node:path'
import { checkDoctor, checkProvider, version } from '../host/guard.mjs'
import { backendRevision, plusExe, plusPatch, payload, linkTools } from '../host/plus.mjs'
import { mixedSamples, evaluateMixed } from '../mouse/mixed.mjs'
import * as matrix from '../dispatch/matrix.mjs'
import * as partial from '../dispatch/partial.mjs'
import * as probe from '../dispatch/scene.mjs'
import * as mouse from '../mouse/guard.mjs'
import { evaluate, keys } from './guard.mjs'
import { evaluatePairs, pairImages, pairSamples } from './pairs.mjs'
import { evaluateRecipient, imageNames } from './recipient-guard.mjs'
import { requireKeyboardCandidate, scenario } from '../host/scenarios.mjs'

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
const mode = scenario(r.feature)
assert.equal(mode.keyboard, true)
// The first capture probe used the keyboard envelope; the receiver and assertions are mouse-only.
const record = mode.mouse ? (g.mouse ?? g.keyboard) : mode.recipient ? g.recipient : g.keyboard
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
if (mode.backendRevision === 'clean-head' || mode.probe) {
  assert.match(r.integration, /^[a-f0-9]{40}$/)
  requireKeyboardCandidate(r.branch, r.changed, mode.partition)
  assert.equal(r.build.backendRevision, mode.backendRevision === 'clean-head' ? r.revision : mode.backendRevision)
} else assert.equal(r.build.backendRevision, backendRevision)
assert.equal(r.build.driverRevision, r.revision)
if (['07', '08'].includes(mode.partition)) {
  const log = readFileSync(join(dir, 'build.log'), 'utf8')
  assert.ok(log.startsWith(`backend=${r.build.backendRevision} driver=${r.revision} `))
  assert.ok(log.includes('RestoreLockedMode=true RestoreSources=local-cache'))
  assert.equal(log.match(/^exit=0$/gm)?.length, 2)
  const probes = log.split(/\r?\n/).filter(line => line.startsWith('TEST ONLY: '))
  if (!mode.probe) {
    assert.equal(r.build.probe, undefined)
    assert.deepEqual(probes, [])
  } else {
    const entry = 'upstream/computer-use/cua-windows/native/entry/'
    const adapter = mode.matrix ? 'bench/rc4/dispatch/PartialBoundary.cs' : 'bench/rc4/dispatch/Boundary.cs'
    const measured = r.build.probe
    assert.deepEqual(probes, ['TEST ONLY: ' + JSON.stringify(measured)])
    assert.deepEqual(Object.keys(measured), [adapter, entry + 'Input.cs', entry + 'NativeServer.cs', entry + 'Boundary.cs'])
    assert.equal(measured[adapter], measured[entry + 'Boundary.cs'])
    for (const [name, hash] of Object.entries(measured)) {
      assert.match(hash, /^[a-f0-9]{64}$/)
      assert.notEqual(hash, r.build.inputs[name])
    }
  }
}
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
// Verify every before-operation sample; a second host is required only during the peer case.
const profiles = [g.provider.host]
const samples = []
if (mode.probe) {
  assert.deepEqual(g.peerGrants, ['accept'])
  assert.notEqual(g.peerHost.pid, g.provider.host.pid)
  assert.equal(g.peerHost.parent, g.provider.host.parent)
  assert.ok(g.peerHost.patch && g.peerHost.patchMatched && g.peerHost.start)
  samples.push(...(mode.matrix ? matrix.samplesFor(r.feature) : mode.partial ? partial.samplesFor(r.feature) : probe.samplesFor(r.build)))
} else if (mode.mixed) {
  assert.deepEqual(g.peerGrants, ['accept'])
  assert.equal(record.close.pid, g.peerHost.pid)
  assert.notEqual(g.peerHost.pid, g.provider.host.pid)
  assert.equal(g.peerHost.parent, g.provider.host.parent)
  assert.ok(g.peerHost.patch && g.peerHost.patchMatched && g.peerHost.start)
  samples.push(...mixedSamples)
} else if (mode.recipient) {
  assert.deepEqual(g.peerGrants, ['accept'])
  assert.notEqual(g.peerHost.pid, g.provider.host.pid)
  assert.equal(g.peerHost.parent, g.provider.host.parent)
  assert.ok(g.peerHost.patch && g.peerHost.patchMatched && g.peerHost.start)
  samples.push(false, false, false, false, false) // initial checks, main selection and sibling
  for (const c of record.cases) {
    const peer = c.name === 'peer'
    if (peer) samples.push(false, true, true, true) // initial check, new client, select and handle
    for (const a of c.actions) {
      if (a.tree) samples.push(peer)
      samples.push(peer, peer) // operation + screenshot
    }
    samples.push(peer, peer) // deliberate error and final observation
    if (peer) samples.push(true, false)
  }
  samples.push(false, false) // before closing the target and after closure
}
assert.equal(g.samples.length, mode.mixed || mode.probe ? samples.length : mode.matrix ? matrix.normalSamples : mode.business ? probe.businessSamples : mode.mouse ? mouse.sampleCount(r.feature) : mode.recipient ? samples.length : 25 + (mode.pairs ? pairSamples : 0))
for (const [i, p] of g.samples.entries()) {
  assert.deepEqual(checkProvider(p, expected, expectedPatch), g.provider.server)
  assert.ok(p.hosts.every(h => h.path === g.launch.dshExe && (!h.patch || h.patchMatched)))
  if (samples[i]) assert.deepEqual(checkProvider({ ...p, ...g.peerCaps }, expected, expectedPatch), g.provider.server)
  const hosts = samples[i] ? [...profiles, g.peerHost] : profiles
  const byPid = (a, b) => a.pid - b.pid
  assert.deepEqual(p.hosts.filter(h => h.profile).sort(byPid), [...hosts].sort(byPid))
  assert.equal(g.provider.host.patch, true)
  assert.deepEqual(p.foreign, [])
  const withFixture = i >= (mode.recipient ? 2 : 1) && i !== g.samples.length - 1
  assert.deepEqual(p.fixtures, withFixture ? [{ ProcessId: record.pid, ExecutablePath: fixture }] : [])
}
const frames = mode.matrix ? matrix.framesFor(r.feature) : mode.partial ? partial.framesFor(r.feature) : mode.probe ? probe.framesFor(r.build) : mode.mouse ? mouse.imageNames : mode.recipient ? imageNames : ['text1', 'text2', 'explicit', 'after', ...(mode.pairs ? pairImages : [])]
for (const name of frames) {
  const image = readFileSync(join(dir, `${name}.png`))
  assert.deepEqual(image, Buffer.from(images[name], 'base64'))
  assert.equal(image.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  assert.ok(image.readUInt32BE(16) && image.readUInt32BE(20))
}
const verdict = mode.matrix ? matrix.evaluate(record, r.feature, r.build)
  : mode.partial ? partial.evaluate(record, r.feature, r.build)
  : mode.probe || mode.business ? probe.evaluate(record, r.feature, r.build) : mode.mixed ? evaluateMixed(record) : mode.mouse ? mouse.evaluate(record, r.feature)
  : mode.recipient ? evaluateRecipient(record) : (mode.pairs ? evaluatePairs : evaluate)(record)
assert.deepEqual(verdict, r.verdict)
assert.deepEqual(verdict, record.verdict)
const ok = Object.values(verdict).every(Boolean)
assert.equal(r.ok, ok)
assert.equal(g.ok, ok)
console.log('Machine evidence verified; inspect PNGs separately:', r.id, r.revision)
console.log(mode.mouse ? record.events.map(e => e.value) : keys(record.events), verdict)
assert.ok(ok, mode.mouse ? 'mouse regression' : 'keyboard regression')
