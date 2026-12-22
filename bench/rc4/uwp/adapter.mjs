// Guest-only UWP fixture lifecycle and dual-observer adapter for plus-uwp.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { run as exec, sha } from '../host/runtime.mjs'
import { observe } from './scene.mjs'

function startObserver(exe, args, cwd) {
  const child = spawn(exe, args, { cwd, env: process.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  let stderr = ''
  child.stderr.setEncoding('utf8').on('data', d => { stderr = (stderr + d).slice(-16384) })
  const queue = []
  const waiters = []
  let closed = false
  const failWaiters = err => {
    closed = true
    while (waiters.length) waiters.shift().reject(err)
  }
  const exited = once(child, 'exit').then(([code, signal]) => {
    failWaiters(new Error(`${exe} exited (${code ?? signal}): ${stderr}`))
    return { code, signal, stderr }
  })
  child.on('error', err => failWaiters(err))
  createInterface({ input: child.stdout }).on('line', line => {
    if (waiters.length) waiters.shift().resolve(line)
    else queue.push(line)
  })
  return {
    child,
    exited,
    stderr: () => stderr,
    async ask(command, timeoutMs = 20000) {
      if (closed || child.exitCode !== null) throw new Error(`${exe} already exited: ${stderr}`)
      const reply = new Promise((resolve, reject) => {
        if (queue.length) return resolve(queue.shift())
        const timer = setTimeout(() => {
          const i = waiters.indexOf(entry)
          if (i >= 0) waiters.splice(i, 1)
          reject(new Error(`${exe} timed out on ${command}: ${stderr}`))
        }, timeoutMs)
        const entry = {
          resolve: line => { clearTimeout(timer); resolve(line) },
          reject: err => { clearTimeout(timer); reject(err) },
        }
        waiters.push(entry)
      })
      child.stdin.write(command + '\n')
      return JSON.parse(await reply)
    },
    async close() {
      try { child.stdin.end() } catch { /* pipe may already be closed */ }
      const done = await Promise.race([exited, delay(5000).then(() => null)])
      if (!done && child.exitCode === null) {
        child.kill()
        return await Promise.race([exited, delay(3000).then(() => ({ code: child.exitCode, signal: child.signalCode, stderr }))])
      }
      return done ?? { code: child.exitCode, signal: child.signalCode, stderr }
    },
  }
}

export async function run({ cua, id, receipt, recheck }) {
  assert.equal(process.env.COMPUTERNAME, 'DSH-CUA-WIN11')
  assert.match(id, /^rc4-[0-9a-f]{8}-[0-9a-f]{4}$/)
  const root = receipt.scratch
  const realLocalAppData = dirname(root)
  const uwpDir = join(root, 'uwp')
  const obsDir = join(root, 'bench/rc4/uwp')
  const psReal = lines => exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `$ErrorActionPreference='Stop'; ${lines.join('; ')}`],
  { env: { ...process.env, LOCALAPPDATA: realLocalAppData }, timeout: 60000 })
  const psRealJson = lines => JSON.parse(psReal([...lines.slice(0, -1), `$(${lines.at(-1)}) | ConvertTo-Json -Compress -Depth 5`]))

  const pre = psRealJson([
    `$pkgs=@(Get-AppxPackage -Name 'Dsh.Cua.Uwp.${id}').Count`,
    `$procs=@(Get-CimInstance Win32_Process -Filter "Name='UwpFixture.exe' OR Name='Witness.exe' OR Name='UwpResolve.exe'").Count`,
    '@{pkgs=$pkgs;procs=$procs}',
  ])
  assert.deepEqual(pre, { pkgs: 0, procs: 0 }, 'pre-existing UWP package or observer process')

  const witnessExe = join(obsDir, 'Witness.exe')
  const resolveExe = join(obsDir, 'UwpResolve.exe')
  assert.equal(sha(witnessExe), receipt.resolveBuild.witness)
  assert.equal(sha(resolveExe), receipt.resolveBuild.exe)

  const manifestPath = join(uwpDir, 'AppxManifest.xml')
  const fixtureExe = join(uwpDir, 'UwpFixture.exe')
  let pkg = null
  let proc = null
  let witness = null
  let probeProc = null

  const readLog = () => {
    if (!pkg) return []
    const dir = join(realLocalAppData, 'Packages', pkg.family, 'LocalState')
    if (!existsSync(dir)) return []
    const lines = []
    for (const file of readdirSync(dir)) {
      if (!/^view-\d+\.log$/i.test(file)) continue
      for (const raw of readFileSync(join(dir, file), 'utf8').split(/\r?\n/)) {
        const line = raw.trim()
        if (line) lines.push(line)
      }
    }
    return lines.sort()
  }

  try {
    const escapedManifest = manifestPath.replaceAll("'", "''")
    psReal([`Add-AppxPackage -Register '${escapedManifest}'`])
    pkg = psRealJson([
      `$p = Get-AppxPackage -Name 'Dsh.Cua.Uwp.${id}'`,
      'if (-not $p) { throw "Package not registered" }',
      '@{full=$p.PackageFullName;family=$p.PackageFamilyName;install=$p.InstallLocation}',
    ])
    assert.equal(pkg.install.toLowerCase(), uwpDir.toLowerCase())
    const aumid = pkg.family + '!App'
    const escapedAumid = aumid.replaceAll("'", "''")
    const escapedExe = fixtureExe.replaceAll("'", "''")
    psReal([`Start-Process 'shell:AppsFolder\\${escapedAumid}'`])

    const deadline = Date.now() + 20000
    while (Date.now() < deadline && !proc) {
      const found = psRealJson([
        `$hit = Get-CimInstance Win32_Process -Filter "Name='UwpFixture.exe'" | Where-Object { $_.ExecutablePath -ieq '${escapedExe}' } | Select-Object -First 1`,
        'if (-not $hit) { @{found=$false} } else { $p = Get-Process -Id $hit.ProcessId; @{found=$true;pid=[int]$p.Id;sid=[int]$p.SessionId;start=$p.StartTime.ToUniversalTime().Ticks.ToString()} }',
      ])
      if (found.found) proc = found
      else await delay(250)
    }
    assert.ok(proc && proc.found, 'UwpFixture.exe did not start')

    const subject = { id, aumid, pid: proc.pid, start: proc.start, sid: proc.sid }
    const observerArgs = [id, String(proc.pid), proc.start, aumid]
    witness = startObserver(witnessExe, observerArgs, obsDir)
    probeProc = startObserver(resolveExe, observerArgs, obsDir)

    const waitForSecondary = async () => {
      const activeDeadline = Date.now() + 55000
      let tid = null
      while (Date.now() < activeDeadline && !tid) {
        const match = readLog().find(line => line.endsWith(' second-activated'))
        if (match) tid = match.split(' ')[2]
        else await delay(200)
      }
      assert.ok(tid, 'secondary CoreWindow did not activate')
      const visibleDeadline = Date.now() + 2500
      let seenVisible = false
      while (Date.now() < visibleDeadline && !seenVisible) {
        seenVisible = readLog().some(line => {
          const parts = line.split(' ')
          return parts[2] === tid && parts[3] === 'visible'
        })
        if (!seenVisible) await delay(100)
      }
      assert.ok(seenVisible, 'secondary CoreWindow did not emit visible event')
      await delay(50)
    }

    const target = {
      subject,
      readLog,
      waitForSecondary,
      sample: kind => witness.ask(kind),
      probe: command => probeProc.ask(command),
    }
    const wrappedRecheck = async fixturePid => {
      await recheck(fixturePid)
      assert.equal(witness.child.exitCode, null, 'witness exited early: ' + witness.stderr())
      assert.equal(probeProc.child.exitCode, null, 'probe exited early: ' + probeProc.stderr())
    }
    await observe({ cua, id, receipt, recheck: wrappedRecheck, target })
  } finally {
    const observerExits = {}
    if (probeProc) observerExits.probe = await probeProc.close()
    if (witness) observerExits.witness = await witness.close()
    try { receipt.uwpFinalLog = readLog() } catch { /* best-effort diagnostic */ }
    if (proc) {
      try {
        psReal([
          `$p = Get-Process -Id ${proc.pid} -ErrorAction SilentlyContinue`,
          `if ($p -and $p.StartTime.ToUniversalTime().Ticks.ToString() -eq '${proc.start}') { Stop-Process -Id $p.Id -Force; $p.WaitForExit(5000) | Out-Null }`,
        ])
      } catch { /* check residuals below */ }
    }
    if (pkg) {
      const escapedFull = pkg.full.replaceAll("'", "''")
      try { psReal([`Remove-AppxPackage -Package '${escapedFull}'`]) } catch { /* check residuals below */ }
    }
    const post = psRealJson([
      `$pkgs=@(Get-AppxPackage -Name 'Dsh.Cua.Uwp.${id}').Count`,
      `$procs=@(Get-CimInstance Win32_Process -Filter "Name='UwpFixture.exe' OR Name='Witness.exe' OR Name='UwpResolve.exe'").Count`,
      '@{pkgs=$pkgs;procs=$procs}',
    ])
    let looseDataRemaining = 0
    const packagesDir = join(realLocalAppData, 'Packages')
    if (post.pkgs === 0 && pkg && existsSync(join(packagesDir, pkg.family))) {
      try { rmSync(join(packagesDir, pkg.family), { recursive: true, force: true, maxRetries: 5 }) } catch { /* count below */ }
    }
    if (existsSync(packagesDir)) {
      const prefix = `Dsh.Cua.Uwp.${id}_`.toLowerCase()
      looseDataRemaining = readdirSync(packagesDir).filter(name => name.toLowerCase().startsWith(prefix)).length
    }
    receipt.uwpCleanup = {
      packagesRemaining: post.pkgs,
      processesRemaining: post.procs,
      looseDataRemaining,
      observerExits,
    }
  }
}
