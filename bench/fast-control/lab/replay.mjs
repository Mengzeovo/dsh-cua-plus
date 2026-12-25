// Read-only offline verifier for v0.3.0 model-free lab evidence directories.
// Never starts a VM, never touches a desktop, and never claims model/speed/T1-safety results.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { basename, join, resolve, win32 } from 'node:path'
import { checkDoctor, checkNative, checkProvider, version } from '../../rc4/host/guard.mjs'
import { plusExe, plusPatch } from '../../rc4/host/plus.mjs'
import { checkGuard05Run } from './guard05-verdict.mjs'
import { checkFocusRun } from './focus-verdict.mjs'
import { scenario } from '../../rc4/host/scenarios.mjs'
import { evaluateRound, summarizeScenario } from '../interference/judge.mjs'
import { buildJudgeRound, checkT1Run } from '../interference/lab-unattended/t1-guard.mjs'

const isSha256 = s => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s)
const isCommit = s => typeof s === 'string' && /^[0-9a-f]{40}$/.test(s)

function checkPng(bytes, expectedBase64) {
  assert.ok(Buffer.isBuffer(bytes), 'missing png buffer')
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'bad png signature')
  assert.ok(bytes.readUInt32BE(16) > 0 && bytes.readUInt32BE(20) > 0, 'zero png dimensions')
  assert.equal(bytes.toString('base64'), expectedBase64, 'png file differs from guest receipt')
}

// Foreground rows identify the observer, not the owner of the observed HWND.
// Keep both local sequences: the two timers are neither continuous nor synchronized.
function foregroundByObserver({ windows: { A, B }, receipts }) {
  const owners = new Map([[A.hwnd, 'A'], [B.hwnd, 'B']])
  const observer = r => r.pid === A.pid ? 'A' : 'B'
  for (const r of receipts) {
    if (!['GotFocus', 'LostFocus', 'TextChanged', 'Click'].includes(r.via)) continue
    if (!Number.isSafeInteger(r.hwnd) || r.hwnd <= 0) continue
    const role = observer(r)
    const root = r.pid === A.pid ? A.hwnd : B.hwnd
    if (r.windowHwnd !== root || (owners.has(r.hwnd) && owners.get(r.hwnd) !== role)) owners.set(r.hwnd, 'unknown')
    else owners.set(r.hwnd, role)
  }
  const byObserver = { A: [], B: [] }
  for (const r of receipts) {
    if (r.via !== 'Foreground') continue
    byObserver[observer(r)].push({
      seq: r.seq, from: owners.get(r.fromHwnd) ?? 'unknown', to: owners.get(r.toHwnd) ?? 'unknown',
    })
  }
  for (const rows of Object.values(byObserver)) rows.sort((a, b) => a.seq - b.seq)
  return byObserver
}

export function checkV030EvidenceFiles({ dirName, report, doctor, rawGuest, images }) {
  assert.ok(report && rawGuest && doctor && images, 'evidence inputs required')
  const { png, pngA, pngB, images: _ignored, ...g } = rawGuest
  assert.deepEqual(g, report.guest, 'report guest mirror differs from guest.json')
  assert.deepEqual(doctor, report.doctor, 'doctor.json differs from report doctor')
  assert.equal(report.id, dirName, 'evidence dir basename must equal run id')
  assert.match(report.id, /^rc4-[0-9a-f]{8}-[0-9a-f]{4}$/)
  assert.equal(report.evidenceScope, 'model-free-functional')
  const mode = scenario(report.feature)
  assert.equal(mode.v030, true, 'only v030 modes belong in this evidence partition')
  assert.equal(g.feature, report.feature)
  assert.equal(report.ok, true)
  assert.equal(g.ok, true)
  assert.ok(!report.error && !g.error && !report.cleanupError)
  assert.equal(report.readOnlyMapping, true)
  assert.ok(isCommit(report.revision) && isSha256(report.archive))
  assert.equal(g.id, report.id)
  assert.equal(g.revision, report.revision)
  assert.equal(g.archive, report.archive)

  assert.equal(report.hostCleaned, true, 'host temporary directory not cleaned')
  assert.equal(report.cleanup?.id, report.id)
  assert.equal(report.cleanup?.cleaned, true, 'guest temporary directory not cleaned')
  assert.deepEqual(report.cleanup.remaining, [])
  assert.equal(report.cleanup.before?.length, 3)
  assert.deepEqual(report.cleanup.before, report.cleanup.after, 'original installation hashes changed')

  checkDoctor(report.doctor)
  assert.equal(g.machine, report.doctor.machine)
  assert.deepEqual(g.runtime, report.runtime)
  assert.equal(g.dsh, version)
  assert.equal(report.runtime.dsh, version)
  assert.equal(report.runtime.provider, version)
  for (const k of ['asar', 'js', 'exe', 'electronExe']) assert.ok(isSha256(report.runtime[k]))

  const root = g.scratch
  assert.equal(win32.basename(root), report.id)
  assert.equal(g.launch?.profile, 'cua-mcp')
  assert.equal(g.launch.home, win32.join(root, 'home'))
  assert.equal(g.launch.dshExe, win32.join(root, 'DeepSeek Harness.exe'))
  const plusRoot = win32.join(root, 'plus')
  const expectedPatch = win32.join(plusRoot, plusPatch)
  assert.equal(g.launch.patch, expectedPatch)
  assert.deepEqual(g.build, report.build)
  assert.equal(report.build.backendRevision, mode.backendRevision, 'Plus backend revision does not match locked mode')
  for (const k of ['exe', 'js', 'patch']) assert.ok(isSha256(report.build[k]))

  const expectedHelper = win32.join(plusRoot, plusExe)
  assert.ok(Array.isArray(g.samples) && g.samples.length > 0, 'no provider samples')
  assert.ok(g.provider?.server && g.provider?.host)
  for (const p of g.samples) {
    assert.deepEqual(checkProvider(p, expectedHelper, expectedPatch), g.provider.server, 'provider helper identity changed')
    assert.ok(Array.isArray(p.hosts) && p.hosts.every(h => h.path === g.launch.dshExe))
    assert.ok(p.hosts.some(h => JSON.stringify(h) === JSON.stringify(g.provider.host)), 'isolated cua-mcp host changed')
    assert.deepEqual(p.foreign, [])
  }

  let extra = {}
  if (mode.labKind === 'form') {
    const fixtureExe = win32.join(root, 'bench/tmp/bin/dsh-cua-fixture.exe')
    assert.deepEqual(g.launch.allowed, [fixtureExe])
    for (const p of g.samples) {
      const okFixtures = p.fixtures?.length === 0 || (p.fixtures?.length === 1 && p.fixtures[0].ProcessId === g.native.pid && p.fixtures[0].ExecutablePath === fixtureExe)
      if (!okFixtures) assert.fail('sample fixture processes do not match the scene')
    }
    assert.deepEqual(g.grants, ['accept'])
    checkNative(g.native, report.id)
    assert.equal(g.native.title, g.native.window.title)
    assert.deepEqual(g.native.actions.map(a => [a.control, a.method, a.result.dispatched]), [['text1', 'setValue', true], ['button1', 'invoke', true]])
    assert.ok(g.native.actions.every(a => a.result.foregroundChanged !== true))
    checkPng(images['native.png'], png)
    assert.deepEqual(report.image, { width: images['native.png'].readUInt32BE(16), height: images['native.png'].readUInt32BE(20), bytes: images['native.png'].length })
    extra = { scope: 'native-form-setValue-invoke-once', grants: g.grants.length }
  } else if (mode.v030Guard05 || mode.v030Focus) {
    const verdict = mode.v030Focus ? checkFocusRun(g, mode) : checkGuard05Run(g, mode)
    assert.deepEqual(g[mode.labKind].verdict, verdict)
    assert.deepEqual(report.verdict, verdict)
    checkPng(images['a.png'], pngA)
    checkPng(images['b.png'], pngB)
    extra = verdict
  } else if (mode.labKind === 't1') {
    const t1Exe = win32.join(root, 'bench/tmp/bin', 'dsh-cua-fixture03.exe')
    assert.deepEqual(g.launch.allowed, [t1Exe], 'T1 launch.allowed must only list fixture03 exe')
    const verdict = checkT1Run(g, { expectedBackendRevision: mode.backendRevision, expectedExePath: t1Exe })
    assert.deepEqual(report.verdict, verdict, 'host verdict differs from replayed T1 verdict')
    const t1Pair = [{ ProcessId: g.t1.windows.A.pid, ExecutablePath: t1Exe }, { ProcessId: g.t1.windows.B.pid, ExecutablePath: t1Exe }].sort((x, y) => x.ProcessId - y.ProcessId)
    for (const p of g.samples) {
      const list = [...(p.fixtures ?? [])].sort((x, y) => x.ProcessId - y.ProcessId)
      if (list.length !== 0 && JSON.stringify(list) !== JSON.stringify(t1Pair)) assert.fail('sample fixture processes do not match the scene')
    }
    assert.ok(g.samples.some(p => p.fixtures.length === 0) && g.samples.some(p => p.fixtures.length === 2), 'expected both pre/post-clean and active T1 samples')
    assert.deepEqual(g.grants, ['accept'], 'T1 requires exactly one session grant')
    checkPng(images['a.png'], pngA)
    checkPng(images['b.png'], pngB)
    const judged = evaluateRound(buildJudgeRound(g.t1, report.id))
    assert.notEqual(judged.verdict, 'pass', 'model-free T1 round without dispatchAt must never pass as T1 safety evidence')
    const sum = summarizeScenario([judged], { minSamples: 1 })
    assert.equal(sum.counts.total, 0)
    extra = {
      scope: 'T1-unattended-observe-A-two-setValue-invoke-B',
      functionalOk: verdict.functionalOk,
      t1CompleteSafetyPass: false,
      judgeVerdict: judged.verdict,
      evidenceGaps: [...new Set(judged.findings.filter(f => f.severity === 'evidence').map(f => f.code))],
      foregroundByObserver: foregroundByObserver(g.t1),
      realRunPoolCount: sum.counts.total,
    }
  } else {
    assert.fail('unknown v030 labKind')
  }
  return { ok: true, id: report.id, feature: report.feature, backendRevision: mode.backendRevision, modelFree: true, speedClaim: false, ...extra }
}

export function verifyEvidenceDir(dir) {
  const abs = resolve(dir)
  const readJson = f => JSON.parse(readFileSync(join(abs, f), 'utf8'))
  const report = readJson('report.json')
  const doctor = readJson('doctor.json')
  const rawGuest = readJson('guest.json')
  const images = {}
  for (const f of ['native.png', 'a.png', 'b.png']) {
    try { images[f] = readFileSync(join(abs, f)) } catch {}
  }
  return checkV030EvidenceFiles({ dirName: basename(abs), report, doctor, rawGuest, images })
}

if (import.meta.main) {
  try {
    assert.equal(process.argv.length, 3, 'usage: node bench/fast-control/lab/replay.mjs <evidence-dir>')
    const out = verifyEvidenceDir(process.argv[2])
    console.log(JSON.stringify(out))
  } catch (e) {
    console.error('Evidence rejected: ' + (e?.message ?? e))
    process.exitCode = 1
  }
}
