#!/usr/bin/env node
// Dedicated VMware lab only. This is not the human takeover or speed acceptance gate.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { checkDoctor, helper } from '../../rc4/host/guard.mjs'
import { run, sha } from '../../rc4/host/runtime.mjs'
import { checkPairProvider } from '../lab/guard05-verdict.mjs'
import { features } from './request.mjs'
import { verifyForm } from './receipt.mjs'
import { pack } from './pack.mjs'

const feature = process.argv[2]
assert.ok(process.argv.length === 3 && ['doctor', ...features].includes(feature), 'expected doctor|form|delayed|missing-receipt')
assert.equal(process.platform, 'win32')
const repo = resolve(import.meta.dirname, '../../..')
const git = (...args) => run('git', args, { cwd: repo })
const main = dirname(resolve(repo, git('rev-parse', '--git-common-dir')))
assert.notEqual(main, repo, 'isolated checkout required')
assert.equal(git('branch', '--show-current'), 'dev/v0.3.1-fast-control')
assert.equal(git('status', '--porcelain'), '', 'clean committed checkout required')
const revision = git('rev-parse', 'HEAD')
git('merge-base', '--is-ancestor', '7a246ffa411ddca8e5ce6a5c72b78bb8a580baf3', revision)
const lab = 'E:/VMMachine/dsh-cua-win11'
const vmx = join(lab, 'dsh-cua-win11.vmx')
const share = '\\\\vmware-host\\Shared Folders\\plus'
const id = 'rc4-' + randomUUID().slice(0, 13)
const evidence = join(repo, 'bench/results/runs', id)
const temp = join(repo, 'bench/tmp', id)
const transfer = join(main, 'bench/tmp', id)
const archive = join(transfer, 'bundle.tar')
const report = { id, feature, revision, started: new Date().toISOString(), ok: false, scope: 'model-free-functional' }
const save = (name, data) => writeFileSync(join(evidence, name), data, { flag: 'wx' })
mkdirSync(dirname(evidence), { recursive: true })
mkdirSync(evidence)
console.log('Evidence:', evidence)

function doctor() {
  const mapped = readFileSync(vmx, 'utf8').split(/\r?\n/)
  const slots = mapped.filter(line => /^sharedFolder\d+\.guestName = "plus"$/i.test(line))
  assert.ok(slots.length)
  for (const entry of slots) {
    const prefix = entry.split('.')[0]
    for (const [key, val] of Object.entries({ enabled: 'TRUE', present: 'TRUE', readAccess: 'TRUE', writeAccess: 'FALSE', hostPath: main })) {
      assert.ok(mapped.includes(`${prefix}.${key} = "${val}"`), `wrong plus mapping: ${key}`)
    }
  }
  report.readOnlyMapping = true
  assert.ok(run('E:/VMware/vmrun.exe', ['list']).split(/\r?\n/).includes(vmx))
  const driver = join(main, '.agents/skills/verify-dsh-cua-plus/verify.mjs')
  report.doctorDriver = sha(driver)
  const raw = run(process.execPath, [driver, 'doctor'], { cwd: main })
  save('doctor.json', raw + '\n')
  report.doctor = JSON.parse(raw)
  checkDoctor(report.doctor)
}

function runGuest() {
  const source = join(share, relative(main, archive))
  const code = [
    `$ErrorActionPreference='Stop'`,
    `if ($env:COMPUTERNAME -ne 'DSH-CUA-WIN11') {throw 'Wrong guest'}` ,
    `$root=Join-Path $env:LOCALAPPDATA '${id}'`,
    `$old='C:\\DeepseekHarness'`,
    `function Original { @('DeepSeek Harness.exe','resources/app.asar','${helper}') | ForEach-Object { (Get-FileHash -LiteralPath (Join-Path $old $_)).Hash } }`,
    `$before=@(Original)`,
    `if (Test-Path -LiteralPath $root) {throw 'Directory already exists'}` ,
    `New-Item -Type Directory -Path $root | Out-Null`,
    `try {`,
    `  $bundle=Join-Path $root 'bundle.tar'`,
    `  Copy-Item -LiteralPath '${source}' -Destination $bundle`,
    `  if ((Get-FileHash -LiteralPath $bundle).Hash -ne '${report.archive}') {throw 'Wrong archive'}`,
    `  & tar.exe -xf $bundle -C $root`,
    `  if ($LASTEXITCODE) { throw 'Unpack failed' }`,
    `  & 'C:\\tools\\nodejs\\node.exe' (Join-Path $root 'bench/fast-control/verify031/guest.mjs') '${id}' '${report.archive}'`,
    `  if ($LASTEXITCODE) { throw 'Missing guest receipt' }`,
    `} finally {`,
    `  function Remaining { Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and ($_.ExecutablePath -like "$root\\*" -or $_.CommandLine -like "*$root*" -or $_.Name -in 'dsh-cua-windows.exe','dsh-cua-fixture.exe','dsh-cua-fixture03.exe','DeepSeek Harness.exe','UwpFixture.exe','Witness.exe','UwpResolve.exe') } | Select-Object -ExpandProperty ProcessId }`,
    `  $running=@(Remaining)`,
    `  if (!$running.Count -and (Resolve-Path -LiteralPath $root).Path -eq (Join-Path $env:LOCALAPPDATA '${id}')) { Remove-Item -LiteralPath $root -Recurse -Force }`,
    `  $end=@{id='${id}';remaining=@(Remaining);cleaned=!(Test-Path -LiteralPath $root);before=$before;after=@(Original)}`,
    `  'END:'+($end | ConvertTo-Json -Compress)`,
    `}`,
  ].join('\n')
  const text = run('pwsh.exe', ['-NoProfile', '-File', join(lab, 'vm.ps1'), '-Interactive', '-Code', code])
  const end = text.match(/^END:(.+)$/m)
  assert.ok(end, 'missing cleanup receipt')
  report.cleanup = JSON.parse(end[1])
  const body = [...text.matchAll(/^CUA:([A-Za-z0-9+/=]+)\s*$/gm)].map(m => m[1]).join('')
  assert.ok(body, 'missing guest receipt')
  const raw = Buffer.from(body, 'base64').toString('utf8')
  save('guest.json', raw + '\n')
  const { pngA, pngB, ...g } = JSON.parse(raw)
  report.guest = g
  if (pngA) save('a.png', Buffer.from(pngA, 'base64'))
  if (pngB) save('b.png', Buffer.from(pngB, 'base64'))
  assert.equal(g.id, id)
  assert.equal(report.cleanup.id, id)
  assert.equal(report.cleanup.cleaned, true)
  assert.deepEqual(report.cleanup.remaining, [])
  assert.equal(report.cleanup.before.length, 3)
  assert.deepEqual(report.cleanup.before, report.cleanup.after)
  if (g.error) throw new Error(g.error)
  assert.equal(g.feature, feature)
  assert.equal(g.revision, report.revision)
  assert.equal(g.archive, report.archive)
  assert.deepEqual(g.runtime, report.runtime)
  assert.equal(g.ok, true)
  assert.deepEqual(g.build, report.build)
  assert.deepEqual(g.linkTools, report.linkTools)
  assert.equal(g.form.request.hostPid, g.provider.host.pid)
  assert.equal(g.form.request.archive, g.archive)
  assert.equal(g.form.request.backendRevision, revision)
  checkPairProvider(g, { buttonMessage: true, shellWitness: true, backendRevision: revision }, g.form)
  report.verdict = verifyForm(feature, id, g.form)
  assert.deepEqual(report.verdict, g.verdict)
  for (const name of ['a.png', 'b.png']) {
    const bytes = readFileSync(join(evidence, name))
    assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
    assert.ok(bytes.readUInt32BE(16) && bytes.readUInt32BE(20))
  }
}

const owned = []
try {
  doctor()
  if (feature === 'doctor') console.log(JSON.stringify(report.doctor, null, 2))
  else {
    for (const path of [temp, transfer]) {
      mkdirSync(dirname(path), { recursive: true })
      assert.equal(realpathSync(dirname(path)), dirname(path))
      mkdirSync(path)
      owned.push(path)
    }
    pack(repo, temp, archive, join(evidence, 'build.log'), report)
    runGuest()
  }
  report.ok = true
} catch (err) { report.error = err.message } finally {
  const errors = []
  for (const path of owned.reverse()) {
    try {
      assert.equal(realpathSync(path), path)
      rmSync(path, { recursive: true, maxRetries: 5, retryDelay: 250 })
      assert.ok(!existsSync(path))
    } catch (err) { errors.push(err.message) }
  }
  report.hostCleaned = errors.length === 0
  if (errors.length) { report.cleanupError = errors; report.ok = false }
  report.finished = new Date().toISOString()
  save('report.json', JSON.stringify(report, null, 2) + '\n')
  assert.equal(JSON.parse(readFileSync(join(evidence, 'report.json'), 'utf8')).id, id)
}
if (report.ok) console.log('PASS', id, feature, report.verdict ?? '')
else { console.error('FAIL', report.error, report.cleanupError ?? ''); process.exitCode = 1 }
