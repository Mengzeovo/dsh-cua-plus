import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { checkInteractiveDoctor } from '../../../rc4/host/guard.mjs'
import { sampleDesktopAsync } from '../../../harness/desktop.mjs'

// Runs inside the guest under plain node.exe before any task host starts.
export async function collectDoctor(execImpl = execFileSync) {
  assert.equal(process.env.COMPUTERNAME, 'DSH-CUA-WIN11', 'DOCTOR_WRONG_MACHINE')
  const runSync = (exe, args, opts = {}) => execImpl(exe, args, { encoding: 'utf8', timeout: 30000, windowsHide: true, ...opts }).trim()
  const desktop = await sampleDesktopAsync(async (exe, args, opts) => runSync(exe, args, opts))
  const sessionRaw = runSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', [
    '$cs = Get-CimInstance Win32_ComputerSystem',
    '$sid = (Get-Process -Id $PID).SessionId',
    `$busy = @(Get-Process node,dsh-cua-windows,dsh-cua-fixture,dsh-cua-fixture03,'DeepSeek Harness' -ErrorAction SilentlyContinue | Where-Object { $_.Id -ne ${process.pid} } | Select-Object -ExpandProperty Id)`,
    '@{ vm = $cs.Manufacturer; sid = $sid; shell = [bool](Get-Process explorer -ErrorAction SilentlyContinue | Where-Object SessionId -eq $sid); busy = $busy } | ConvertTo-Json -Compress',
  ].join('; ')])
  const session = JSON.parse(sessionRaw)
  session.busy = session.busy == null ? [] : Array.isArray(session.busy) ? session.busy : [session.busy]
  const doctor = { machine: process.env.COMPUTERNAME, feature: 'doctor', ready: true, desktop, session }
  checkInteractiveDoctor(doctor)
  return doctor
}

if (process.argv[2]) {
  collectDoctor().then(d => { writeFileSync(process.argv[2], JSON.stringify(d, null, 2) + '\n'); console.log('DOCTOR_OK') }, e => { console.error(e.stack || String(e)); process.exitCode = 1 })
}
