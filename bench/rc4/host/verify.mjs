#!/usr/bin/env node
// Dedicated lab only. No runtime installation, profile edits, share changes, or desktop fallback.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { checkT1Run } from '../../fast-control/interference/lab-unattended/t1-guard.mjs'
import { checkDoctor, checkNative, helper, winBin } from './guard.mjs'
import { run, runtime, sha } from './runtime.mjs'
import { checkV030GitFacts, requireKeyboardCandidate, requireV022Candidate, scenario, v030EvidenceDir, v030ExtraSources } from './scenarios.mjs'

assert.equal(process.platform, 'win32')
const feature = process.argv[2]
assert.equal(process.argv.length, 3, 'expected one lab scenario')
const mode = scenario(feature)
const { keyboard, partition } = mode
const plus = mode.plus ? await import('./plus.mjs') : null
const candidate = mode.v030Guard05 ? await import('../../fast-control/lab/guard05-verdict.mjs') : null
const focus = mode.v030Focus ? await import('../../fast-control/lab/focus-verdict.mjs') : null
const dpi = Boolean(mode.dpi || feature === 'plus-dpi')
const uwp = Boolean(mode.uwp)
const adapter = mode.probe ? await import('../dispatch/probe.mjs') : null
const probe = mode.matrix ? adapter?.matrix : adapter
const checks = mode.matrix ? await import('../dispatch/matrix.mjs')
  : mode.partial ? await import('../dispatch/partial.mjs')
  : mode.probe || mode.business ? await import('../dispatch/scene.mjs') : mode.mouse ? await import('../mouse/guard.mjs') : mode.recipient ? await import('../keyboard/recipient-guard.mjs') : keyboard ? await import('../keyboard/guard.mjs') : dpi ? await import('../dpi/guard.mjs') : uwp ? await import('../uwp/guard.mjs') : null
const mixed = mode.mixed ? await import('../mouse/mixed.mjs') : null
const imageNames = mode.matrix ? checks.framesFor(feature)
  : mode.business ? ['before', 'after'] : mode.mouse || mode.recipient ? checks.imageNames : ['text1', 'text2', 'explicit', 'after']
const pairs = mode.pairs ? await import('../keyboard/pairs.mjs') : null
if (pairs) imageNames.push(...pairs.pairImages)
const repo = resolve(import.meta.dirname, '../../..')
const git = (...args) => run('git', args, { cwd: repo })
const main = dirname(resolve(repo, git('rev-parse', '--git-common-dir')))
assert.notEqual(repo, main, 'use an isolated worktree')
const lab = 'E:/VMMachine/dsh-cua-win11'
const vmx = join(lab, 'dsh-cua-win11.vmx')
const share = String.raw`\\vmware-host\Shared Folders\plus`
const id = 'rc4-' + randomUUID().slice(0, 13)
const evidence = mode.v030 ? v030EvidenceDir(main, mode, id) : join(main, '.scratch/rc4-sync/evidence', partition, id)
const buildDir = join(repo, 'bench/tmp', id)
let ownsBuild = false
let uwpFixtureDir = null
let uwpProbeDir = null
const temp = join(evidence, 'transfer')
const archive = join(temp, 'bundle.tar')
const report = { id, feature, started: new Date().toISOString(), ok: false, repo, main, share, ...(mode.v030 ? { evidenceScope: 'model-free-functional' } : {}) }
const json = v => JSON.stringify(v, null, 2) + '\n'
const save = (file, value) => writeFileSync(join(evidence, file), value)
mkdirSync(evidence, { recursive: true })
mkdirSync(temp)
console.log('Evidence:', evidence)

function pack() {
  assert.equal(git('status', '--porcelain'), '', 'run from a clean worktree')
  report.revision = git('rev-parse', 'HEAD')
  if (mode.v030) {
    report.integration = git('rev-parse', 'refs/heads/integration/v030-fast-control')
    git('merge-base', '--is-ancestor', report.integration, report.revision)
    report.branch = git('branch', '--show-current')
    checkV030GitFacts({ branch: report.branch, revision: report.revision, integrationHead: report.integration, isAncestor: true, clean: git('status', '--porcelain') === '' })
    if (mode.v030Guard05 || mode.v030Focus) git('merge-base', '--is-ancestor', mode.backendRevision, report.revision)
  } else if (mode.v022) {
    report.integration = git('rev-parse', 'refs/heads/integration/rc4-sync')
    git('merge-base', '--is-ancestor', report.integration, report.revision)
    git('merge-base', '--is-ancestor', plus.backendRevision, report.integration)
    report.branch = git('branch', '--show-current')
    requireV022Candidate(report.branch)
  } else if (mode.backendRevision === 'clean-head' || mode.probe) {
    report.integration = git('rev-parse', 'refs/heads/integration/rc4-sync')
    git('merge-base', '--is-ancestor', report.integration, report.revision)
    git('merge-base', '--is-ancestor', plus.backendRevision, report.integration)
    report.branch = git('branch', '--show-current')
    report.changed = git('diff', '--no-renames', '--name-only', report.integration, report.revision).split(/\r?\n/)
    requireKeyboardCandidate(report.branch, report.changed, partition)
  }
  assert.ok(process.env.DSH_NODE_EXECUTABLE, 'DSH_NODE_EXECUTABLE is required')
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
  if (plus) {
    report.linkTools = plus.measureTools(root)
    files.push(...Object.keys(report.linkTools))
  }
  const testFiles = mode.recipient ? ['RecipientFixture.cs', 'recipient.mjs', 'recipient-guard.mjs', 'guard.mjs']
    : ['Fixture.cs', 'scenario.mjs', 'guard.mjs']
  if (pairs) testFiles.push('pairs.mjs')
  const scene = uwp ? ['bench/fixtures/win/Fixture.cs', 'bench/rc4/uwp/scene.mjs', 'bench/rc4/uwp/guard.mjs', 'bench/rc4/uwp/adapter.mjs']
    : mode.mouse ? ['Fixture.cs', 'scenario.mjs', 'guard.mjs'].map(n => 'bench/rc4/mouse/' + n)
    : keyboard ? testFiles.map(n => 'bench/rc4/keyboard/' + n)
    : dpi ? ['Fixture.cs', 'scenario.mjs', 'guard.mjs', 'png.mjs'].map(n => 'bench/rc4/dpi/' + n)
    : ['bench/fixtures/win/Fixture.cs', 'bench/rc4/host/native.mjs']
  const sources = [...scene, ...['desktop', 'paths', 'dsh-mcp', 'programs', 'native-fixture'].map(x => `bench/harness/${x}.mjs`),
    'bench/rc4/abba/plan.mjs', ...['guest', 'guest-probes', 'runtime', 'guard', 'scenarios'].map(x => `bench/rc4/host/${x}.mjs`)]
  if (mode.matrix) sources.push('bench/rc4/dispatch/matrix.mjs')
  else if (mode.partial) sources.push('bench/rc4/dispatch/partial.mjs')
  else if (mode.probe || mode.business) sources.push('bench/rc4/dispatch/scene.mjs')
  if (mode.mixed) sources.push('bench/rc4/mouse/mixed.mjs')
  if (plus) sources.push('bench/rc4/host/plus.mjs')
  if (mode.v030) sources.push(...v030ExtraSources(mode))
  git('ls-files', '--error-unmatch', ...sources)
  for (const name of files) assert.ok(lstatSync(join(root, name)).isFile())
  for (const name of sources) assert.ok(lstatSync(join(repo, name)).isFile())
  const manifest = { id, feature, runtime: report.runtime, revision: report.revision }
  if (partition === '11') manifest.calibration = report.calibration = mode
  const extra = []
  if (plus) {
    mkdirSync(dirname(buildDir), { recursive: true })
    mkdirSync(buildDir)
    ownsBuild = true
    report.build = plus.buildPlus({ repo, dir: buildDir, driverRevision: report.revision,
      probe, source: mode.backendRevision, log: join(evidence, 'build.log') })
    if (mode.v030) assert.equal(report.build.backendRevision, mode.backendRevision, 'Plus backend must equal the locked revision')
    manifest.build = report.build
    extra.push(...plus.payload.map(n => 'plus/' + n))
  }
  if (uwp) {
    const uwpNativeRoot = join(repo, 'bench/rc4/uwp/.native')
    const beforeDirs = existsSync(uwpNativeRoot) ? new Set(readdirSync(uwpNativeRoot)) : new Set()
    uwpFixtureDir = join(uwpNativeRoot, id)
    run('pwsh.exe', ['-NoProfile', '-File', 'bench/rc4/uwp/build-fixture.ps1', '-RunId', id], { cwd: repo, timeout: 180000 })
    const afterFixtureDirs = new Set(readdirSync(uwpNativeRoot))
    run('pwsh.exe', ['-NoProfile', '-File', 'bench/rc4/uwp/build-probe.ps1', '-BackendRevision', report.revision], { cwd: repo, timeout: 180000 })
    const newProbeDirs = readdirSync(uwpNativeRoot).filter(n => !afterFixtureDirs.has(n) && !beforeDirs.has(n))
    assert.equal(newProbeDirs.length, 1, 'expected one new probe build directory')
    uwpProbeDir = join(uwpNativeRoot, newProbeDirs[0])
    const { directory: probeDir, ...resolveBuild } = JSON.parse(readFileSync(join(uwpProbeDir, 'probe.json'), 'utf8'))
    assert.equal(resolve(probeDir), resolve(uwpProbeDir))
    report.resolveBuild = manifest.resolveBuild = resolveBuild
    const uwpPayload = ['AppxManifest.xml', 'Icon.png', 'Splash.png', 'StoreLogo.png', 'Tile.png', 'UwpFixture.exe']
    const dstUwp = join(buildDir, 'uwp')
    mkdirSync(dstUwp, { recursive: true })
    for (const file of uwpPayload) {
      copyFileSync(join(uwpFixtureDir, 'uwp', file), join(dstUwp, file))
      extra.push('uwp/' + file)
    }
    const probeBin = join(uwpProbeDir, '.build/CuaWindows/bin/Release/net48')
    const obsFiles = [
      'Witness.exe', 'UwpResolve.exe', 'UwpResolve.exe.config',
      'CuaProtocol.dll', 'Humanizer.dll', 'Json.More.dll', 'JsonPointer.Net.dll', 'JsonSchema.Net.dll',
      'Microsoft.Bcl.AsyncInterfaces.dll', 'Microsoft.WindowsAPICodePack.Core.dll', 'Microsoft.WindowsAPICodePack.Shell.dll',
      'System.Buffers.dll', 'System.Collections.Immutable.dll', 'System.IO.Pipelines.dll', 'System.Memory.dll',
      'System.Numerics.Vectors.dll', 'System.Runtime.CompilerServices.Unsafe.dll', 'System.Text.Encodings.Web.dll',
      'System.Text.Json.dll', 'System.Threading.Tasks.Extensions.dll',
    ]
    const dstObs = join(buildDir, 'bench/rc4/uwp')
    mkdirSync(dstObs, { recursive: true })
    for (const file of obsFiles) {
      copyFileSync(join(probeBin, file), join(dstObs, file))
      extra.push('bench/rc4/uwp/' + file)
    }
  }
  writeFileSync(join(temp, 'measurement.json'), json(manifest))
  run('tar.exe', ['-cf', archive, '-C', root, ...files, '-C', repo, ...sources,
    ...(plus ? ['-C', buildDir, ...extra] : []), '-C', temp, 'measurement.json'])
  report.files = run('tar.exe', ['-tf', archive]).split(/\r?\n/)
  assert.deepEqual(report.files, [...files, ...sources, ...extra, 'measurement.json'])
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
    `  function Remaining { Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and ($_.ExecutablePath -like "$root\\*" -or $_.CommandLine -like "*$root*" -or $_.Name -in 'dsh-cua-windows.exe','dsh-cua-fixture.exe','DeepSeek Harness.exe','UwpFixture.exe','Witness.exe','UwpResolve.exe') } | Select-Object -ExpandProperty ProcessId }`,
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
  const { png, pngA, pngB, images, ...g } = JSON.parse(raw)
  report.guest = g
  if (png) save('native.png', Buffer.from(png, 'base64'))
  if (pngA) save('a.png', Buffer.from(pngA, 'base64'))
  if (pngB) save('b.png', Buffer.from(pngB, 'base64'))
  if (keyboard) for (const name of imageNames) {
    if (images?.[name]) save(`${name}.png`, Buffer.from(images[name], 'base64'))
  }
  if (dpi) g.dpi?.windows.forEach((w, i) => w.shots.forEach((s, j) => {
    if (s.png) save(`dpi-${i}-${j}.png`, Buffer.from(s.png, 'base64'))
  }))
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
  if (partition === '11') assert.deepEqual(g.calibration, mode)
  if (plus) {
    assert.deepEqual(g.build, report.build)
    assert.deepEqual(g.linkTools, report.linkTools)
  }
  if (keyboard) {
    for (const name of imageNames) {
      const bytes = readFileSync(join(evidence, name + '.png'))
      assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
      assert.ok(bytes.readUInt32BE(16) && bytes.readUInt32BE(20))
    }
    report.verdict = mixed ? mixed.evaluateMixed(g.mouse) : mode.mouse ? checks.evaluate(g.mouse, feature)
      : mode.recipient ? checks.evaluateRecipient(g.recipient) : (pairs?.evaluatePairs ?? checks.evaluate)(g.keyboard)
    assert.deepEqual(report.verdict, (mode.mouse ? g.mouse : mode.recipient ? g.recipient : g.keyboard).verdict)
    assert.ok(Object.values(report.verdict).every(Boolean), `${mode.mouse ? 'mouse' : 'keyboard'} regression: ${json(report.verdict)}`)
    assert.equal(g.ok, true)
    return
  }
  assert.equal(g.ok, true)
  if (dpi) {
    if (feature === 'plus-dpi') {
      report.verdict = checks.checkDpi(g)
      assert.deepEqual(report.verdict, g.dpi.summary)
    } else {
      const parts = checks.analyzeDpi(g)
      assert.ok(parts.screens.length === 3 && parts.drag.length === 3 && parts.resize.during > 0 && parts.resize.recovered)
      report.verdict = { ...parts, waivedStableMismatch: !parts.covered }
      assert.deepEqual(report.verdict, g.dpi.summary)
    }
    g.dpi.windows.forEach((w, i) => w.shots.forEach((s, j) => {
      assert.equal(readFileSync(join(evidence, `dpi-${i}-${j}.png`)).toString('base64'), s.png)
    }))
    return
  }
  if (uwp) {
    assert.deepEqual(g.resolveBuild, report.resolveBuild)
    assert.equal(g.uwpCleanup.packagesRemaining, 0)
    assert.equal(g.uwpCleanup.processesRemaining, 0)
    assert.equal(g.uwpCleanup.looseDataRemaining, 0)
    report.verdict = checks.checkObservation(g.uwp, g.uwp.subject, { build: report.build, probe: report.resolveBuild })
    assert.deepEqual(report.verdict, { enumeration: true, retained: true, explicit: 'not-triggered', nativeExplicit: 'uncached-class-rejection' })
    assert.deepEqual(report.verdict, g.uwp.layers)
    return
  }
  if (mode.v030T1 || mode.v030Guard05 || mode.v030Focus) {
    assert.deepEqual(g.launch?.allowed, [join(g.scratch, 'bench/tmp/bin', 'dsh-cua-fixture03.exe')], 'T1 launch.allowed must only list fixture03')
    report.verdict = mode.v030Guard05 ? candidate.checkGuard05Run(g, mode)
      : mode.v030Focus ? focus.checkFocusRun(g, mode)
      : checkT1Run(g, { expectedBackendRevision: mode.backendRevision, expectedExePath: join(g.scratch, 'bench/tmp/bin', 'dsh-cua-fixture03.exe') })
    if (mode.v030Guard05 || mode.v030Focus) assert.deepEqual(report.verdict, g[mode.labKind].verdict)
    assert.equal(report.verdict.functionalOk, true)
    assert.equal(report.verdict.t1CompleteSafetyPass, false)
    for (const [b64, name] of [[pngA, 'a.png'], [pngB, 'b.png']]) {
      assert.ok(b64, 'missing test window screenshot')
      const shot = readFileSync(join(evidence, name))
      assert.equal(shot.toString('base64'), b64)
      assert.equal(shot.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
      assert.ok(shot.readUInt32BE(16) && shot.readUInt32BE(20))
    }
    return
  }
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
    assert.equal(temp, join(evidence, 'transfer'))
    rmSync(temp, { recursive: true, maxRetries: 5 })
    if (ownsBuild) {
      assert.equal(buildDir, resolve(repo, 'bench/tmp', id))
      rmSync(buildDir, { recursive: true, maxRetries: 5 })
    }
    if (uwpFixtureDir && existsSync(uwpFixtureDir)) {
      assert.equal(uwpFixtureDir, resolve(repo, 'bench/rc4/uwp/.native', id))
      rmSync(uwpFixtureDir, { recursive: true, maxRetries: 5 })
    }
    if (uwpProbeDir && existsSync(uwpProbeDir)) {
      assert.equal(dirname(uwpProbeDir), resolve(repo, 'bench/rc4/uwp/.native'))
      rmSync(uwpProbeDir, { recursive: true, maxRetries: 5 })
    }
    const uwpNativeRoot = resolve(repo, 'bench/rc4/uwp/.native')
    if (uwp && existsSync(uwpNativeRoot) && readdirSync(uwpNativeRoot).length === 0) {
      rmSync(uwpNativeRoot, { recursive: true, maxRetries: 3 })
    }
    report.hostCleaned = !existsSync(temp) && (!ownsBuild || !existsSync(buildDir)) &&
      (!uwpFixtureDir || !existsSync(uwpFixtureDir)) && (!uwpProbeDir || !existsSync(uwpProbeDir))
    assert.ok(report.hostCleaned)
  } catch (e) { report.cleanupError = e.message; report.ok = false }
  report.finished = new Date().toISOString()
  save('report.json', json(report))
}
if (!report.ok) { console.error(report.error, report.cleanupError || ''); process.exitCode = 1 }
else console.log('Machine checks passed; inspect this run’s PNGs before acceptance')
