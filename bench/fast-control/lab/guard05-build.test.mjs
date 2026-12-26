// Compile from the frozen export with the already available esbuild and NuGet cache. No desktop or package installation.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import { exportPlusInputs, measurePlus, payload, plusExe, plusPatch } from '../../rc4/host/plus.mjs'
import { scenario } from '../../rc4/host/scenarios.mjs'
import { checkShellRoot } from './test-support/check-shell-root.mjs'

const builds = {
  guard05: 'v030-guard05', focus: 'v030-focus-xproc',
  button: 'v030-button-prepared', 'button-default': 'v030-button-prepared',
  shell: 'v030-button-shell', 'shell-default': 'v030-button-shell',
  production: 'clean-head',
}

for (const [kind, feature] of Object.entries(builds)) test(kind + ': compile archived plugin and net48 helper without starting either', { timeout: 150000 }, t => {
  const production = kind === 'production'
  const button = kind === 'button', focus = kind !== 'guard05'
  const candidate = button || kind === 'button-default'
  const shell = kind === 'shell', shellExport = shell || kind === 'shell-default'
  const repo = resolve(import.meta.dirname, '../../..')
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true }).trim()
  const head = git('rev-parse', 'HEAD')
  const source = production ? feature : scenario(feature).backendRevision
  const revision = production ? head : source
  assert.notEqual(revision, scenario('v030-t1-v022').backendRevision)
  const temp = mkdtempSync(join(tmpdir(), 'isolated-guard05-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const dir = join(temp, 'rc4-00000000-0000')
  mkdirSync(dir)
  const { cwd, backendRevision } = exportPlusInputs(repo, dir, source, head)
  assert.equal(backendRevision, revision)
  if (!focus) for (const name of ['guard05-contract', 'guard05-vm']) {
    const file = 'bench/fast-control/lab/' + name + '.mjs'
    const source = base => readFileSync(join(base, file), 'utf8').replaceAll('\r\n', '\n')
    assert.ok(source(cwd) === source(repo), 'pinned candidate disagrees with driver: ' + name)
  }
  const main = dirname(git('rev-parse', '--path-format=absolute', '--git-common-dir'))
  const esbuild = createRequire(import.meta.url).resolve('esbuild', { paths: [repo, main] })
  const entry = join(cwd, focus ? 'scripts/build.mjs' : 'bench/fast-control/lab/build-guard05.mjs')
  const script = [
    "import { registerHooks } from 'node:module'",
    `registerHooks({ resolve(s, ctx, next) { return next(s === 'esbuild' ? ${JSON.stringify(pathToFileURL(esbuild).href)} : s, ctx) } })`,
    `await import(${JSON.stringify(pathToFileURL(entry).href)})`,
  ].join('\n')
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script, entry, ...(focus ? [] : [revision])], {
    cwd, windowsHide: true, encoding: 'utf8', timeout: 120000,
    env: { ...process.env, CuaShellTrial: String(shell), CuaButtonTrial: String(button), RestoreLockedMode: 'true', NuGetAudit: 'false', RestoreSources: process.env.NUGET_PACKAGES || join(process.env.USERPROFILE, '.nuget/packages'), DOTNET_CLI_TELEMETRY_OPTOUT: '1' },
  })
  assert.equal(r.status, 0, (r.stdout + r.stderr).slice(-1800))
  const measured = measurePlus(dir, head, {}, source)
  assert.equal(measured.files[plusExe], measured.exe)
  const protocol = readFileSync(join(cwd, 'native/bin/win-x64/CuaProtocol.dll'))
  const text = readFileSync(join(cwd, 'lib/windows.js'), 'utf8')
  for (const op of ['armBatchGuard', 'getBatchGuardStatus', 'cancelBatchGuard', 'disarmBatchGuard'])
    assert.equal(protocol.includes(Buffer.from(op, 'utf16le')), production || !focus, 'unexpected protocol admission: ' + op)
  if (focus) {
    const exe = readFileSync(join(cwd, plusExe))
    for (const symbol of ['QueryAutomation2', 'DisableAutoSetFocus', 'ReadAutoSetFocus', 'ReadSelectionOffset']) assert.ok(exe.includes(Buffer.from(symbol)), symbol)
    assert.equal(exe.includes(Buffer.from('FocusButton')), button)
    assert.equal(exe.includes(Buffer.from('ShellButton')), shell)
    assert.equal(exe.includes(Buffer.from('SendMessageTimeoutW')), production || button || shell)
    for (const symbol of ['WinFormsBinding', 'WinFormsAction', 'TryWinForms'])
      assert.equal(exe.includes(Buffer.from(symbol)), production, symbol)
    if (production) checkReleasePackage(cwd, dir, git, head)
    if (shell) checkShellRoot(join(cwd, plusExe))
    assert.equal(existsSync(join(cwd, 'bench/fast-control/lab/ShellButton.cs')), shellExport)
    assert.equal(existsSync(join(cwd, 'bench/fast-control/lab/FocusButton.cs')), candidate)
    if (candidate || shellExport) {
      const file = shellExport ? 'bench/fast-control/lab/ShellButton.cs' : 'bench/fast-control/lab/FocusButton.cs'
      const source = base => readFileSync(join(base, file), 'utf8').replaceAll('\r\n', '\n')
      assert.equal(source(cwd), source(repo), 'button source must match the frozen experiment')
    }
    assert.ok(!exe.includes(Buffer.from('BeforeValueWrite')))
    assert.doesNotMatch(text, /cua-mcp\/guard05|beforeCandidateWrite|GUARD05_RESULT=|runTwoStep/)
    assert.equal(exe.includes(Buffer.from('CheckFastWrite')), production)
    for (const token of ['armBatchGuard', 'cua_fast_form']) assert.equal(text.includes(token), production)
  } else {
    for (const token of [revision, 'cua-mcp/guard05', 'armBatchGuard', 'beforeCandidateWrite', 'DSH-CUA-WIN11', 'A baseline mismatch', 'foregroundPid']) assert.ok(text.includes(token), token)
  }
  assert.equal(existsSync(join(cwd, 'bench/rc4/host/guest.mjs')), false)
  assert.equal(existsSync(join(cwd, 'fast-control/guard/receipt-check.mjs')), false)
})

// The lab export omits distribution docs. Restore only those from the same commit and let npm choose the files.
function checkReleasePackage(cwd, dir, git, head) {
  const docs = ['LICENSE', 'upstream/LICENSE', 'README.md']
  const tar = join(dir, 'docs.tar')
  git('archive', '--format=tar', '--output=' + tar, head, '--', ...docs)
  const win = process.platform === 'win32'
  const options = { cwd, windowsHide: true, timeout: 30000, encoding: 'utf8' }
  execFileSync(win ? 'tar.exe' : 'tar', ['-xf', tar], options)
  const args = ['pack', '--json', '--dry-run', '--offline', '--ignore-scripts', '--no-update-notifier']
  const result = win ? execFileSync('cmd.exe', ['/d', '/c', 'npm', ...args], options) : execFileSync('npm', args, options)
  const [pkg] = JSON.parse(result)
  assert.equal(pkg.name, 'dsh-cua-plus')
  assert.equal(pkg.version, JSON.parse(readFileSync(join(cwd, 'package-lock.json'), 'utf8')).version)
  assert.deepEqual(pkg.files.map(f => f.path).sort(), [...payload.filter(p => p !== plusPatch), ...docs].sort())
}
