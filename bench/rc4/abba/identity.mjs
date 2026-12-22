import assert from 'node:assert/strict'
import { win32 } from 'node:path'
import { checkDoctor, checkProvider, helper, version } from '../host/guard.mjs'
import { revisions } from './plan.mjs'
import { linkTools, payload } from '../host/plus.mjs'

const hash = /^[0-9a-f]{64}$/
const commit = /^[0-9a-f]{40}$/
const exe = 'native/bin/win-x64/dsh-cua-windows.exe'
const patchFile = 'dev/cua-mcp.patch.yml'

export function identify(r, { id, variant, driverRevision, backendRevision }) {
  const g = r.guest
  assert.match(id, /^rc4-[a-f0-9]{8}-[a-f0-9]{4}$/)
  assert.ok(Object.hasOwn(revisions, variant))
  assert.match(driverRevision, commit)
  assert.match(backendRevision, commit)
  if (variant !== 'B') assert.equal(backendRevision, revisions[variant])
  assert.ok(r.ok === true && g.ok === true && !r.error && !g.error && r.readOnlyMapping === true)
  assert.equal(r.id, id)
  assert.equal(g.id, id)
  assert.equal(r.revision, driverRevision)
  assert.equal(g.revision, driverRevision)
  assert.match(r.archive, hash)
  assert.equal(g.archive, r.archive)
  assert.ok(Date.parse(r.finished) > Date.parse(r.started))
  assert.ok(r.hostCleaned === true && r.cleanup.cleaned === true && !r.cleanupError && r.cleanup.id === id)
  assert.deepEqual(r.cleanup.remaining, [])
  assert.equal(r.cleanup.before.length, 3)
  assert.deepEqual(r.cleanup.before, r.cleanup.after)
  checkDoctor(r.doctor)
  assert.equal(g.machine, r.doctor.machine)
  for (const [session, desktop] of [[g.session, g.desktop], [g.finalSession, g.end]]) {
    checkDoctor({ ...r.doctor, session, desktop })
    assert.equal(session.sid, r.doctor.session.sid)
  }
  assert.deepEqual(g.runtime, r.runtime)
  for (const field of ['exe', 'js', 'asar', 'electronExe']) assert.match(r.runtime[field], hash)
  for (const v of [g.dsh, r.runtime.dsh, r.runtime.provider]) assert.equal(v, version)
  const root = g.scratch
  assert.ok(win32.isAbsolute(root) && win32.basename(root) === id)
  const at = (...args) => win32.join(root, ...args)
  const plus = variant !== 'A'
  const path = plus ? at('plus', exe) : at(helper)
  const patch = plus ? at('plus', patchFile) : null
  assert.equal(g.launch.patch, patch)
  assert.equal(g.launch.profile, 'cua-mcp')
  assert.equal(g.launch.home, at('home'))
  assert.equal(g.launch.dshExe, at('DeepSeek Harness.exe'))
  const build = plus ? r.build : r.runtime
  if (plus) {
    assert.deepEqual(g.build, build)
    assert.deepEqual(r.linkTools, linkTools)
    assert.deepEqual(g.linkTools, linkTools)
    assert.equal(g.linkConfig.offline, 'true')
    assert.equal(g.linkConfig.notifier, 'false')
    assert.equal(g.linkConfig.ignoreScripts, 'true')
    for (const key of ['cache', 'store']) assert.equal(win32.normalize(g.linkConfig[key]), at('home', key))
    assert.deepEqual(Object.keys(build.files).sort(), [...payload].sort())
    for (const digest of [...Object.values(build.files), ...Object.values(build.inputs)]) assert.match(digest, hash)
    assert.equal(build.backendRevision, backendRevision)
    assert.equal(build.driverRevision, driverRevision)
    for (const [key, file] of [['exe', exe], ['js', 'lib/windows.js'], ['patch', patchFile]]) {
      assert.match(build[key], hash)
      assert.equal(build.files[file], build[key])
    }
    for (const name of ['package.json', 'scripts/build.mjs', patchFile]) assert.match(build.inputs[name], hash)
    assert.equal(build.inputs[patchFile], build.patch)
  } else {
    assert.ok(!r.build && !g.build && !r.linkTools && !g.linkTools && !g.linkConfig)
  }
  assert.ok(g.samples.length >= 2)
  for (const p of g.samples) {
    assert.deepEqual(p.foreign, [])
    assert.deepEqual(checkProvider(p, path, patch), g.provider.server)
    assert.deepEqual(p.hosts.filter(h => h.profile), [g.provider.host])
    assert.ok(p.hosts.every(h => h.path === g.launch.dshExe && (!h.patch || (plus && h.patchMatched === true))))
    assert.equal(g.provider.host.patch, plus)
  }
  return { id, variant, driverRevision, backendRevision, archive: r.archive, dsh: g.dsh, path, patch,
    patchHash: build.patch ?? null, exe: build.exe, js: build.js, server: g.provider.server }
}
