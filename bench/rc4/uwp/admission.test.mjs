// Synthetic copies of the preflight shape only; never use these as lab evidence.
import assert from 'node:assert/strict'
import test from 'node:test'
import { replayAdmission } from './admission.mjs'

const run = { doctorId: 'verify-abcdef01-2345', controllerId: '091000-12345' }
const desktop = { sessionFlags: 1, locked: false, logonUI: false, idleMs: 2000 }
const doctor = { id: run.doctorId, feature: 'doctor', machine: 'DSH-CUA-WIN11', ready: true, node: 'v24.15.0',
  session: { sid: 1, vm: 'VMware, Inc.', busy: [], shell: true, desktop: '0.3.0.0' }, desktop }
const guard = { sameVM: true, sid: 1, shell: true, busyCount: 0, inputOverride: false, lockedOverride: false, ok: true }
const policy = value => ({ AllowDevelopmentWithoutDevLicense: value, AllowAllTrustedApps: value,
  AllowDeveloperUnlock: value, BlockNonAdminUserInstall: value })
const appx = { exists: true, module: 'Appx', version: '2.0.1.0' }
const dll = { file: true, size: 10000, version: '14.39.33519.0' }
const probe = { ...run, utc: '2026-12-20T01:10:02.6750504Z', finished: '2026-12-20T01:10:05.1046482Z', probeComplete: true,
  begin: { ...guard, desktop: { ...desktop, idleMs: 4000 } }, end: { ...guard, desktop: { ...desktop, idleMs: 5900 } },
  os: { build: '26300', version: '10.0.26300', workstation: true, arch: 'AMD64', ps64: true, ps: '5.1.26100.9444' },
  policy: { unlock: policy('valueAbsent'), policy: policy('valueAbsent'), mdm: policy('keyAbsent') },
  cmd: { 'Get-AppxPackage': appx, 'Add-AppxPackage': { ...appx, register: true }, 'Remove-AppxPackage': { ...appx },
    'Get-WindowsDeveloperLicense': { exists: true, module: 'WindowsDeveloperLicense', version: '1.0.0.0' } },
  license: 'unknown:InvalidOperationException',
  residual: { fixtureProcesses: 0, looseData: 0, priorRoots: 0, currentUserPackages: 0 },
  frameworks: [{ name: 'Microsoft.VCLibs.140.00', arch: 'X64', framework: true, status: 'Ok', publisherMatch: true,
    version: '14.0.33519.0', min: true, dll: { 'MSVCP140_APP.dll': dll, 'VCRUNTIME140_APP.dll': { ...dll },
      'VCRUNTIME140_1_APP.dll': { ...dll } } }],
}

test('absent keys/values and the legacy query exception mean unknown, not denial or permission', () => {
  assert.equal(replayAdmission(doctor, probe), 'permission-unknown')
})

test('a restrictive DWORD wins across sources, even against local developer settings and a legacy positive', () => {
  for (const key of ['unlock', 'policy', 'mdm']) {
    for (const name of Object.keys(probe.policy[key])) {
      const p = structuredClone(probe)
      p.policy.unlock.AllowDevelopmentWithoutDevLicense = 1
      p.license = { returned: true, isValid: true, expires: '12/31/2026' }
      p.policy[key][name] = name === 'BlockNonAdminUserInstall' ? 1 : 0
      assert.equal(replayAdmission(doctor, p), 'restriction-observed', `${key}.${name}`)
    }
  }
})

test('only report the local developer DWORD, never grant permission or infer it from adjacent signals', () => {
  const p = structuredClone(probe)
  p.license = { returned: true, isValid: true, expires: '12/31/2026' }
  p.policy.policy.AllowDevelopmentWithoutDevLicense = 1
  p.policy.mdm = { ...policy('valueAbsent'), AllowDeveloperUnlock: 1 }
  p.policy.unlock.AllowAllTrustedApps = 1
  for (const value of ['keyAbsent', 'valueAbsent', '1', true, 2, 'unknown', 'unknownType']) {
    p.policy.unlock.AllowDevelopmentWithoutDevLicense = value
    assert.equal(replayAdmission(doctor, p), 'permission-unknown')
  }
  p.policy.unlock.AllowDevelopmentWithoutDevLicense = 1
  assert.equal(replayAdmission(doctor, p), 'developer-setting-observed')
  for (const value of [null, 'keyAbsent', 'unknown', 'unknownType', 2, '0', false]) {
    p.policy.mdm.AllowDeveloperUnlock = value
    assert.equal(replayAdmission(doctor, p), 'permission-unknown')
  }
  delete p.policy.mdm
  assert.equal(replayAdmission(doctor, p), 'permission-unknown')
})

test('reject incomplete, mixed or out-of-order observations even with an affirmative local setting', () => {
  for (const change of [
    d => { d.machine = 'other' }, d => { d.ready = false }, d => { d.session.busy = [1] },
    d => { d.session.vm = ['VMware'] }, (d, p) => { d.session.sid = p.begin.sid = p.end.sid = 2 },
    d => { d.desktop.idleMs = 4500 }, (d, p) => { p.os.ps = '' }, d => { delete d.node },
    d => { d.id = 'verify-12345678-abcd' }, (d, p) => { d.id = p.doctorId = 'wrong' },
    (d, p) => { p.controllerId = '260000-12345' }, (d, p) => { delete p.controllerId },
    (d, p) => { p.probeComplete = false }, (d, p) => { p.failure = { line: 10 } },
    (d, p) => { p.utc = 'not a timestamp' }, (d, p) => { p.finished = p.utc },
    (d, p) => { p.utc = '2026-02-30T01:10:02.6750504Z' }, (d, p) => { p.finished = '2026-12-20T01:10:02.6750503Z' },
    (d, p) => { p.os.arch = 'ARM64' }, (d, p) => { p.os.ps64 = false }, (d, p) => { p.os.workstation = false },
    (d, p) => { p.os.build = '19045'; p.os.version = '10.0.19045' }, (d, p) => { p.os.version = '10.0.19045' },
  ]) {
    const [d, p] = structuredClone([doctor, probe])
    p.policy.unlock.AllowDevelopmentWithoutDevLicense = 1
    change(d, p)
    assert.equal(replayAdmission(d, p), 'invalid-observation', String(change))
  }
})

test('require the same idle unlocked session throughout, with no overrides, activity or residue', () => {
  for (const side of ['begin', 'end']) {
    for (const change of [{ sameVM: false }, { sid: 2 }, { shell: false }, { busyCount: 1 }, { ok: false },
      { inputOverride: true }, { lockedOverride: null }, { desktop: { ...desktop, locked: true } },
      { desktop: { ...desktop, logonUI: true } }, { desktop: { ...desktop, sessionFlags: 0 } },
      { desktop: { ...desktop, idleMs: 1999 } }]) {
      const p = { ...probe, [side]: { ...probe[side], ...change } }
      assert.equal(replayAdmission(doctor, p), 'invalid-observation', side + JSON.stringify(change))
    }
  }
  const p = structuredClone(probe)
  p.end.desktop.idleMs = 3000
  assert.equal(replayAdmission(doctor, p), 'invalid-observation')
  for (const key of Object.keys(probe.residual)) {
    for (const value of [1, '0', null]) {
      const residual = { ...probe.residual, [key]: value }
      assert.equal(replayAdmission(doctor, { ...probe, residual }), 'invalid-observation', key)
    }
  }
})

test('the current user needs the three Appx commands, including Register, from the observed module', () => {
  for (const name of ['Get-AppxPackage', 'Add-AppxPackage', 'Remove-AppxPackage']) {
    const changes = [{ exists: false }, { module: 'other' }, { version: '' }]
    if (name === 'Add-AppxPackage') changes.push({ register: false })
    for (const change of changes) {
      const cmd = { ...probe.cmd, [name]: { ...probe.cmd[name], ...change } }
      assert.equal(replayAdmission(doctor, { ...probe, cmd }), 'dependency-unverified', name)
    }
  }
})

test('verify a single matching x64 framework and its own three nonempty APP DLLs', () => {
  const [f] = probe.frameworks
  const check = frameworks => assert.equal(replayAdmission(doctor, { ...probe, frameworks }), 'dependency-unverified')
  check([])
  check([f, f])
  for (const change of [{ name: 'other' }, { arch: 'X86' }, { framework: false }, { status: 'Error' },
    { publisherMatch: false }, { min: false }, { version: '13.0.33519.0' }, { dll: null }]) check([{ ...f, ...change }])
  for (const name of Object.keys(f.dll)) {
    for (const value of ['missing', 'unknown', { ...dll, file: false }, { ...dll, size: 0 }, { ...dll, version: '' }]) {
      check([{ ...f, dll: { ...f.dll, [name]: value } }])
    }
  }
})
