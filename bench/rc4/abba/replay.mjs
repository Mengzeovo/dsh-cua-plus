// Offline only: always load fresh copies of both receipts; never write to the archive.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { basename, join, resolve, win32 } from 'node:path'
import { identify } from './identity.mjs'
import { revisions } from './plan.mjs'
import { checkNative, helper } from '../host/guard.mjs'
import { scenario } from '../host/scenarios.mjs'

function verify(dir, driverRevision, variant) {
  const read = file => JSON.parse(readFileSync(join(dir, file), 'utf8'))
  const r = read('report.json')
  const { png, ...guest } = read('guest.json')
  assert.deepEqual(guest, r.guest)
  assert.deepEqual(read('doctor.json'), r.doctor)
  const expected = { id: basename(dir), variant, driverRevision, backendRevision: revisions[variant] }
  const identity = identify(r, expected)
  checkNative(guest.native, r.id)
  const n = guest.native
  const fixture = win32.join(guest.scratch, 'bench/tmp/bin/dsh-cua-fixture.exe')
  assert.deepEqual(guest.launch.allowed, [fixture])
  assert.equal(guest.samples.length, 8)
  for (const [i, p] of guest.samples.entries()) {
    assert.deepEqual(p.fixtures, i > 0 && i < 7 ? [{ ProcessId: n.pid, ExecutablePath: fixture }] : [])
  }
  assert.equal(n.title, n.window.title)
  assert.ok(n.before.startsWith(`- [42/${n.window.windowId}] Window `))
  assert.deepEqual(n.actions.map(a => [a.control, a.method, a.result.dispatched, a.result.foregroundChanged === true]), [
    ['text1', 'setValue', true, false], ['button1', 'invoke', true, false],
  ])
  assert.deepEqual(guest.grants, ['accept'])
  const image = readFileSync(join(dir, 'native.png'))
  assert.deepEqual(image, Buffer.from(png, 'base64'))
  assert.equal(image.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  assert.deepEqual(r.image, { width: image.readUInt32BE(16), height: image.readUInt32BE(20), bytes: image.length })
  assert.ok(r.image.width > 0 && r.image.height > 0)
  const corrupt = {
    wrongHost: x => { x.guest.dsh = '0.3.0-rc.2' },
    stale: x => { x.id = 'rc4-00000000-0000' },
    wrongDriver: x => { x.revision = x.guest.revision = 'e'.repeat(40) },
    swappedArchive: x => { x.guest.archive = '0'.repeat(64) },
    wrongPatch: x => { x.guest.launch.patch = variant === 'A' ? 'plus.yml' : null },
    wrongHelper: x => { x.guest.samples[1].helpers[0].path = 'old.exe' },
    residue: x => { x.cleanup.remaining.push(11) },
    hostCleanup: x => { x.hostCleaned = false },
    guestCleanup: x => { x.cleanup.cleaned = false },
    digest: x => { (x.guest.build ?? x.guest.runtime).js = 'e'.repeat(64) },
  }
  if (variant !== 'A') {
    const log = readFileSync(join(dir, 'build.log'), 'utf8')
    assert.ok(log.includes(`backend=${identity.backendRevision} driver=${driverRevision}`))
    assert.equal(log.match(/^exit=0$/gm)?.length, 2)
    corrupt.fallback = x => {
      for (const p of x.guest.samples) for (const h of p.helpers) h.path = win32.join(x.guest.scratch, helper)
    }
    corrupt.command = x => { x.guest.samples[0].hosts.find(h => h.profile).patchMatched = false }
    corrupt.onlineLink = x => { x.guest.linkConfig.offline = 'false' }
    corrupt.dll = x => { x.guest.build.files['native/bin/win-x64/CuaProtocol.dll'] = 'd'.repeat(64) }
    corrupt.wrongSource = x => { x.build.backendRevision = x.guest.build.backendRevision = revisions[variant === 'V' ? 'B' : 'V'] }
  }
  for (const [key, mutate] of Object.entries(corrupt)) {
    const copy = structuredClone(r)
    mutate(copy)
    assert.throws(() => identify(copy, expected), { name: 'AssertionError' }, key)
  }
  console.log(JSON.stringify({ identity, rejected: Object.keys(corrupt), inspectPngSeparately: true }))
  return r
}

const [driver, ...dirs] = process.argv.slice(2)
if (driver === '--historical-02') {
  assert.equal(dirs.length, 1)
  console.log('Historical A: negative controls only, NOT calibration or formal data')
  assert.equal(verify(resolve(dirs[0]), '105b8934695030ad1bd3daa641e403e087560516', 'A').id, 'rc4-e3157bc5-3f10')
} else {
  assert.equal(dirs.length, 3, 'usage: replay.mjs driverSHA A-dir V-dir B-dir')
  const runs = dirs.map((d, i) => verify(resolve(d), driver, 'AVB'[i]))
  assert.equal(new Set(runs.map(r => r.id)).size, 3)
  for (const [i, r] of runs.entries()) {
    assert.equal(r.feature, `abba-${'AVB'[i]}-native`)
    assert.equal(r.guest.feature, r.feature)
    assert.deepEqual(r.calibration, scenario(r.feature))
    assert.deepEqual(r.guest.calibration, r.calibration)
    assert.deepEqual(r.runtime, runs[0].runtime)
    assert.deepEqual(r.guest.environment, runs[0].guest.environment)
    if (i) assert.ok(Date.parse(r.started) >= Date.parse(runs[i - 1].finished))
  }
  assert.notEqual(runs[1].build.exe, runs[2].build.exe, 'cannot distinguish the two native builds')
  console.log('Calibration only. Inspect all three native.png files. No suite or performance verdict.')
}
