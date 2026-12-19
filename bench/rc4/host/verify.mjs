#!/usr/bin/env node
// Dedicated lab only. No runtime installation, profile edits, share changes, or desktop fallback.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { checkDoctor, checkNative, helper, winBin } from './guard.mjs'
import { run, runtime, sha } from './runtime.mjs'

assert.equal(process.platform, 'win32')
assert.deepEqual(process.argv.slice(2), ['builtin-native'])
const repo = resolve(import.meta.dirname, '../../..')
const git = (...args) => run('git', args, { cwd: repo })
const main = dirname(resolve(repo, git('rev-parse', '--git-common-dir')))
assert.notEqual(repo, main, 'use an isolated worktree')
const lab = 'E:/VMMachine/dsh-cua-win11'
const vmx = join(lab, 'dsh-cua-win11.vmx')
const share = String.raw`\\vmware-host\Shared Folders\plus`
const id = 'rc4-' + randomUUID().slice(0, 13)
const evidence = join(main, '.scratch/rc4-sync/evidence/02', id)
const temp = join(evidence, 'transfer')
const archive = join(temp, 'bundle.tar')
const report = { id, feature: 'builtin-native', started: new Date().toISOString(), ok: false, repo, main, share }
const json = v => JSON.stringify(v, null, 2) + '\n'
const save = (file, value) => writeFileSync(join(evidence, file), value)
mkdirSync(evidence, { recursive: true })
mkdirSync(temp)
console.log('Evidence:', evidence)

function pack() {
  assert.equal(git('status', '--porcelain'), '', 'run from a clean worktree')
  report.revision = git('rev-parse', 'HEAD')
  const root = dirname(process.env.DSH_NODE_EXECUTABLE)
  report.runtime = runtime(root)
  const native = readdirSync(join(root, winBin)).filter(f => f.endsWith('.dll')).map(f => `${winBin}/${f}`)
  const modules = 'resources/app.asar.unpacked/dsh/node_modules'
  const files = ['DeepSeek Harness.exe', 'icudtl.dat', 'ffmpeg.dll', 'snapshot_blob.bin', 'v8_context_snapshot.bin',
    'resources/app.asar', helper, helper + '.config', ...native,
    // DSH walks the installation dependency graph even for the minimal cua-mcp profile.
    ...['@deepseek-ai/dsh-session-log-export/node_modules/fflate',
      '@deepseek-ai/libreoffice-kit', '@deepseek-ai/libreoffice-kit-win32-x64', '@swc/helpers', 'base64-js',
      'brotli', 'clone', 'dfa', 'fast-deep-equal', 'fflate', 'fontkit', 'pako', 'restructure', 'saxes', 'tiny-inflate',
      'unicode-properties', 'unicode-trie', 'xmlchars'].map(name => `${modules}/${name}/package.json`),
    ...['node-addon-require-builtin-win32-x64-msvc/prebuilt/win32-x64-msvc-napi-v9.node',
      'fast-deep-equal/index.js', 'fast-deep-equal/es6/index.js',
      'koffi/package.json', 'koffi/index.js', 'koffi/index.cjs', 'koffi/src/koffi/src/static.js', 'koffi/src/koffi/src/static.cjs',
      'koffi/src/koffi/index.js', 'koffi/src/koffi/index.cjs', 'koffi/src/koffi/indirect.cjs', 'koffi/src/koffi/indirect.js',
      '@koromix/koffi-win32-x64/index.js', '@koromix/koffi-win32-x64/package.json',
      '@koromix/koffi-win32-x64/win32_x64/koffi.node'].map(f => `${modules}/${f}`),
    ...readdirSync(join(root, modules, '@img/sharp-win32-x64/lib')).filter(f => /\.(node|dll)$/.test(f)).map(f => `${modules}/@img/sharp-win32-x64/lib/${f}`)]
  // Static .NET assembly redirects, not DSH configuration. Never copy the adjacent helper log.
  assert.equal(sha(join(root, helper + '.config')), '0ccac3815cd0cf1e22e4ddd6fb634c6866d7aa7a02a136e1f0b035b4fb0740ff')
  const sources = ['bench/fixtures/win/Fixture.cs', ...['desktop', 'paths', 'dsh-mcp', 'programs', 'native-fixture'].map(x => `bench/harness/${x}.mjs`),
    ...['guest', 'runtime', 'guard', 'native'].map(x => `bench/rc4/host/${x}.mjs`)]
  git('ls-files', '--error-unmatch', ...sources)
  for (const name of files) assert.ok(lstatSync(join(root, name)).isFile())
  for (const name of sources) assert.ok(lstatSync(join(repo, name)).isFile())
  const manifest = { id, runtime: report.runtime, revision: report.revision }
  writeFileSync(join(temp, 'measurement.json'), json(manifest))
  run('tar.exe', ['-cf', archive, '-C', root, ...files, '-C', repo, ...sources, '-C', temp, 'measurement.json'])
  report.files = run('tar.exe', ['-tf', archive]).split(/\r?\n/)
  assert.deepEqual(report.files, [...files, ...sources, 'measurement.json'])
  report.archive = sha(archive)
}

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
    `  & 'C:\\tools\\nodejs\\node.exe' (Join-Path $root 'bench/rc4/host/guest.mjs') '${id}' '${report.archive}'`,
    `  if ($LASTEXITCODE) { throw 'Missing guest receipt' }`,
    `} finally {`,
    `  function Remaining { Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and ($_.ExecutablePath -like "$root\\*" -or $_.CommandLine -like "*$root*" -or $_.Name -in 'dsh-cua-windows.exe','dsh-cua-fixture.exe','DeepSeek Harness.exe') } | Select-Object -ExpandProperty ProcessId }`,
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
  const { png, ...g } = JSON.parse(raw)
  report.guest = g
  if (png) save('native.png', Buffer.from(png, 'base64'))
  assert.equal(g.id, id)
  assert.equal(report.cleanup.id, id)
  assert.equal(report.cleanup.cleaned, true)
  assert.deepEqual(report.cleanup.remaining, [])
  assert.equal(report.cleanup.before.length, 3)
  assert.deepEqual(report.cleanup.before, report.cleanup.after)
  if (g.error) throw new Error(g.error)
  assert.equal(g.ok, true)
  assert.equal(g.revision, report.revision)
  assert.equal(g.archive, report.archive)
  assert.deepEqual(g.runtime, report.runtime)
  checkNative(g.native, id)
  const bytes = readFileSync(join(evidence, 'native.png'))
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  report.image = { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), bytes: bytes.length }
  assert.ok(report.image.width && report.image.height)
}

try {
  pack()
  doctor()
  runGuest()
  report.ok = true
} catch (e) { report.error = e.stack.replace(/(Users[\\/]+)[^\\/]+/gi, '$1<REDACTED>') } finally {
  try {
    assert.equal(temp, resolve(main, '.scratch/rc4-sync/evidence/02', id, 'transfer'))
    rmSync(temp, { recursive: true, maxRetries: 5 })
    report.hostCleaned = !existsSync(temp)
    assert.ok(report.hostCleaned)
  } catch (e) { report.cleanupError = e.message; report.ok = false }
  report.finished = new Date().toISOString()
  save('report.json', json(report))
}
if (!report.ok) { console.error(report.error, report.cleanupError || ''); process.exitCode = 1 }
else console.log('Machine checks passed; inspect native.png before acceptance')
