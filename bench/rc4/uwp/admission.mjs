import assert from 'node:assert/strict'
import { checkDesktop, checkDoctor } from '../host/guard.mjs'

const restrictive = { AllowDevelopmentWithoutDevLicense: 0, AllowAllTrustedApps: 0, AllowDeveloperUnlock: 0, BlockNonAdminUserInstall: 1 }

function utc(value) {
  // DateTime.UtcNow.ToString('o') has seven fractional digits. Keep all seven when ordering samples.
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{7}Z$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value.slice(0, 23) + 'Z'
}

function checkObservation(d, p) {
  checkDoctor(d)
  assert.equal(d.session.vm, 'VMware, Inc.')
  assert.match(d.node, /^v\d+\.\d+\.\d+$/)
  assert.ok(version(p.os.ps))
  assert.match(d.id, /^verify-[0-9a-f]{8}-[0-9a-f]{4}$/)
  assert.equal(p.doctorId, d.id)
  assert.match(p.controllerId, /^(?:[01]\d|2[0-3])[0-5]\d[0-5]\d-\d{5}$/)
  assert.ok(p.probeComplete === true && !Object.hasOwn(p, 'failure'))
  assert.ok(utc(p.utc) && utc(p.finished) && p.utc < p.finished)
  assert.equal(d.session.sid, 1)
  let idle = d.desktop.idleMs
  for (const g of [p.begin, p.end]) {
    assert.ok(g.ok === true && g.sameVM === true && g.sid === d.session.sid && g.shell === true)
    assert.ok(g.busyCount === 0 && g.inputOverride === false && g.lockedOverride === false)
    checkDesktop(g.desktop)
    assert.ok(g.desktop.idleMs >= idle)
    idle = g.desktop.idleMs
  }
  assert.deepEqual(p.residual, { fixtureProcesses: 0, looseData: 0, priorRoots: 0, currentUserPackages: 0 })
  const os = p.os
  assert.ok(os.workstation === true && os.arch === 'AMD64' && os.ps64 === true)
  assert.match(os.build, /^[1-9]\d*$/)
  assert.ok(Number.isSafeInteger(Number(os.build)) && Number(os.build) >= 22000 && os.version === `10.0.${os.build}`)
}

function version(value) {
  return typeof value === 'string' && /^\d+(?:\.\d+){3}$/.test(value) && value.split('.').every(part => Number(part) <= 65535)
}

function dependencies({ cmd, frameworks }) {
  if (!Array.isArray(frameworks) || frameworks.length !== 1) return false
  const [f] = frameworks
  if (f?.name !== 'Microsoft.VCLibs.140.00' || f.arch !== 'X64' || f.framework !== true || f.status !== 'Ok' ||
    f.publisherMatch !== true || f.min !== true || !version(f.version) || Number(f.version.split('.')[0]) < 14) return false
  for (const name of ['MSVCP140_APP.dll', 'VCRUNTIME140_APP.dll', 'VCRUNTIME140_1_APP.dll']) {
    const dll = f.dll?.[name]
    if (dll?.file !== true || !Number.isSafeInteger(dll.size) || dll.size < 1 || !version(dll.version)) return false
  }
  return ['Get-AppxPackage', 'Add-AppxPackage', 'Remove-AppxPackage'].every(name => {
    const c = cmd?.[name]
    return c?.exists === true && c.module === 'Appx' && version(c.version)
  }) && cmd['Add-AppxPackage'].register === true
}

export function replayAdmission(doctor, probe) {
  try { checkObservation(doctor, probe) } catch { return 'invalid-observation' }
  const sources = ['unlock', 'policy', 'mdm'].map(key => probe.policy?.[key])
  if (sources.some(source => Object.entries(restrictive).some(([name, value]) => source?.[name] === value))) {
    return 'restriction-observed'
  }
  if (!dependencies(probe)) return 'dependency-unverified'
  // Absent is not an affirmative setting. An unreadable or unrecognised value may hide a restriction.
  const known = sources.every(source => {
    const values = Object.keys(restrictive).map(name => source?.[name])
    return values.every(v => v === 'keyAbsent') || values.every(v => [0, 1, 'valueAbsent'].includes(v))
  })
  return known && probe.policy.unlock.AllowDevelopmentWithoutDevLicense === 1
    ? 'developer-setting-observed' : 'permission-unknown'
}
