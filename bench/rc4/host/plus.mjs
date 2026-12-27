// Only build the audited revision. Export tracked inputs, never a working copy or a prebuilt dependency tree.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { appendFileSync, lstatSync, mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { run, sha } from './runtime.mjs'
import { revisions } from '../abba/plan.mjs'
import { previousDispatch, v030Backends } from './scenarios.mjs'

export const backendRevision = revisions.B
export function buildRevision(source, driverRevision) {
  assert.match(driverRevision, /^[0-9a-f]{40}$/)
  if (source === 'clean-head') return driverRevision // only statically registered candidates, never a caller-supplied ref
  assert.ok(source === previousDispatch || source === revisions.V || source === revisions.B || Object.values(v030Backends).includes(source), 'unknown backend')
  return source
}
export const plusExe = 'native/bin/win-x64/dsh-cua-windows.exe'
export const plusPatch = 'dev/cua-mcp.patch.yml'

// rc.4 Desktop ships pnpm 11.28.5. Pin only the manifest, launcher, JS bundle and link worker.
const toolsDir = 'resources/runtime/primary-runtime/dependencies/pnpm/'
export const launcher = toolsDir + 'bin/pnpm.mjs'
export const linkTools = {
  [toolsDir + 'bin/pnpm.mjs']: 'ff3224d46b47fbb24a7e9fe15fededef7e00892d07d4e376b6762d4899906bfd',
  [toolsDir + 'dist/pnpm.mjs']: 'e3738fda08262f74611d7a1ffc11b3e87fa52b466c07eb73211d179ebcb98810',
  [toolsDir + 'dist/worker.js']: '5878ae8493ead2e083a4fbf33844d2d463ecebb1a1cd3fc86c04be16721bf156',
  [toolsDir + 'package.json']: '2dd7bab34254562873ed6a748748f7259b727b143c2f8cca9966069cfdcae800',
}
export function measureTools(root) {
  const files = fingerprints(root, Object.keys(linkTools))
  assert.deepEqual(files, linkTools)
  return files
}

export function offlineEnv(home) {
  return { HOME: home, USERPROFILE: home, APPDATA: join(home, 'roaming'), LOCALAPPDATA: join(home, 'local'),
    TMP: join(home, 'tmp'), TEMP: join(home, 'tmp'), NODE_DISABLE_COMPILE_CACHE: '1',
    PNPM_HOME: join(home, 'pnpm'), PNPM_CONFIG_STORE_DIR: join(home, 'store'), PNPM_CONFIG_CACHE_DIR: join(home, 'cache'),
    PNPM_CONFIG_STATE_DIR: join(home, 'state'), PNPM_CONFIG_OFFLINE: 'true', PNPM_CONFIG_IGNORE_SCRIPTS: 'true',
    PNPM_CONFIG_UPDATE_NOTIFIER: 'false', PNPM_CONFIG_PACKAGE_IMPORT_METHOD: 'copy',
    NPM_CONFIG_OFFLINE: 'true', NPM_CONFIG_IGNORE_SCRIPTS: 'true', NPM_CONFIG_UPDATE_NOTIFIER: 'false',
    NPM_CONFIG_CACHE: join(home, 'cache'), NPM_CONFIG_USERCONFIG: join(home, '.npmrc'),
  }
}
const metadata = ['package.json', 'cordis.patch.yml', plusPatch, 'icon.svg', 'locale/en.json', 'locale/zh.json']
const provider = 'upstream/computer-use/cua-windows'
const sources = [...metadata, 'package-lock.json', 'scripts/build.mjs', ...[
  'src', 'native/Directory.Build.props', 'native/protocol.schema.json', 'native/entry', 'native/protocol',
].map(name => provider + '/' + name)]
const native = [
  'CuaProtocol.dll',
  'dsh-cua-windows.exe',
  'dsh-cua-windows.exe.config',
  'Humanizer.dll',
  'Json.More.dll',
  'JsonPointer.Net.dll',
  'JsonSchema.Net.dll',
  'Microsoft.Bcl.AsyncInterfaces.dll',
  'Microsoft.WindowsAPICodePack.Core.dll',
  'Microsoft.WindowsAPICodePack.dll',
  'Microsoft.WindowsAPICodePack.ExtendedLinguisticServices.dll',
  'Microsoft.WindowsAPICodePack.Sensors.dll',
  'Microsoft.WindowsAPICodePack.Shell.dll',
  'Microsoft.WindowsAPICodePack.ShellExtensions.dll',
  'System.Buffers.dll',
  'System.Collections.Immutable.dll',
  'System.CommandLine.dll',
  'System.ComponentModel.Annotations.dll',
  'System.IO.Pipelines.dll',
  'System.Memory.dll',
  'System.Numerics.Vectors.dll',
  'System.Runtime.CompilerServices.Unsafe.dll',
  'System.Text.Encodings.Web.dll',
  'System.Text.Json.dll',
  'System.Threading.Tasks.Extensions.dll',
  ...'cs de es fr it ja ko pl pt-BR ru tr zh-Hans zh-Hant'.split(' ').map(l => `${l}/System.CommandLine.resources.dll`),
]
export const payload = [...metadata, 'lib/windows.js', ...native.map(n => 'native/bin/win-x64/' + n)]

function fingerprints(base, names) {
  return Object.fromEntries(names.map(name => {
    const file = join(base, name)
    assert.ok(lstatSync(file).isFile())
    return [name, sha(file)]
  }))
}

export function measurePlus(root, driverRevision, inputs, source = revisions.B) {
  const backendRevision = buildRevision(source, driverRevision)
  const files = fingerprints(join(root, 'plus'), payload)
  return { backendRevision, driverRevision, inputs, files, exe: files[plusExe], js: files['lib/windows.js'], patch: files[plusPatch] }
}

// Export the accepted Git revision, never dependencies or loose files from the checkout.
export function exportPlusInputs(repo, dir, source, driverRevision) {
  assert.equal(run('git', ['rev-parse', 'HEAD'], { cwd: repo }), driverRevision)
  const backendRevision = buildRevision(source, driverRevision)
  const tar = join(dir, 'inputs.tar')
  const cwd = join(dir, 'plus')
  mkdirSync(cwd)
  // Frozen backends predate the optional task model import. Preserve their original inputs.
  const inputs = source === 'clean-head' ? [
    ...sources, 'fast-control/model-route', 'fast-control/context', 'fast-control/sequence',
    'fast-control/forms', 'fast-control/guard/policy.mjs',
  ] : source === v030Backends.guard05 ? [
    ...sources, 'fast-control/model-route/index.mjs', 'fast-control/model-route/plugin.mjs',
    ...['policy', 'program', 'service'].map(n => 'fast-control/guard/' + n + '.mjs'),
    ...['build-guard05', 'guard05-contract', 'guard05-host', 'guard05-vm'].map(n => 'bench/fast-control/lab/' + n + '.mjs'),
  ] : source === v030Backends.focus || source === v030Backends.button || source === v030Backends.shell
    ? [...sources, 'fast-control/model-route/index.mjs', 'fast-control/model-route/plugin.mjs',
      ...(source === v030Backends.shell ? ['bench/fast-control/lab/ShellButton.cs'] : []),
      ...(source === v030Backends.button ? ['bench/fast-control/lab/FocusButton.cs'] : [])]
    : sources
  run('git', ['archive', '--format=tar', '--output=' + tar, backendRevision, '--', ...inputs], { cwd: repo })
  run(process.platform === 'win32' ? 'tar.exe' : 'tar', ['-xf', tar, '-C', cwd])
  return { cwd, backendRevision }
}

export function buildPlus({ repo, dir, driverRevision, log, source = revisions.B, probe }) {
  assert.equal(run('git', ['status', '--porcelain'], { cwd: repo }), '', 'unclean driver checkout')
  if ([v030Backends.guard05, v030Backends.focus, v030Backends.button, v030Backends.shell].includes(source))
    assert.ok(!probe, 'no probe overlays on isolated candidates')
  const { cwd, backendRevision } = exportPlusInputs(repo, dir, source, driverRevision)
  const names = readdirSync(cwd, { recursive: true }).filter(n => !lstatSync(join(cwd, n)).isDirectory())
    .map(name => name.replaceAll('\\', '/')).sort()
  const inputs = fingerprints(cwd, names)
  let measurement
  if (probe) {
    run('git', ['archive', '--format=tar', '--output=' + join(dir, 'probe.tar'), driverRevision, '--', probe.adapter], { cwd: repo })
    run('tar.exe', ['-xf', join(dir, 'probe.tar'), '-C', cwd])
    probe.instrument(cwd)
    measurement = [probe.adapter, ...['Input.cs', 'NativeServer.cs', 'Boundary.cs'].map(name => probe.entry + name)]
  }
  const compiled = measurement ? fingerprints(cwd, measurement) : null
  const env = { ...process.env, RestoreLockedMode: 'true', DOTNET_CLI_TELEMETRY_OPTOUT: '1',
    CuaButtonTrial: String(source === v030Backends.button),
    CuaShellTrial: String(source === v030Backends.shell),
    RestoreSources: process.env.NUGET_PACKAGES || join(process.env.USERPROFILE, '.nuget/packages'),
    npm_config_logs_max: '0', npm_config_update_notifier: 'false' }
  function build(exe, args) {
    const r = spawnSync(exe, args, { cwd, env, encoding: 'utf8', windowsHide: true, timeout: 180000 })
    const output = [exe + ' ' + args.join(' '), r.stdout, r.stderr, r.error?.message, 'exit=' + r.status, ''].join('\n')
    appendFileSync(log, output.replace(/(Users[\\/]+)[^\\/\n]+/gi, '$1<REDACTED>'))
    if (r.error) throw r.error
    assert.equal(r.status, 0, 'isolated build failed; inspect build.log')
  }
  appendFileSync(log, `backend=${backendRevision} driver=${driverRevision} node=${process.version} RestoreLockedMode=true RestoreSources=local-cache\n`)
  build('cmd.exe', ['/d', '/c', 'npm', 'ci', '--offline', '--legacy-peer-deps', '--ignore-scripts', '--no-audit', '--no-fund'])
  build(process.execPath, source === v030Backends.guard05 ? ['bench/fast-control/lab/build-guard05.mjs', backendRevision] : ['scripts/build.mjs'])
  assert.deepEqual(fingerprints(cwd, names), { ...inputs, ...Object.fromEntries(
    Object.entries(compiled ?? {}).filter(([name]) => name in inputs)) })
  if (compiled) {
    assert.deepEqual(fingerprints(cwd, measurement), compiled)
    appendFileSync(log, `TEST ONLY: ${JSON.stringify(compiled)}\n`)
    return { ...measurePlus(dir, driverRevision, inputs, source), probe: compiled }
  }
  return measurePlus(dir, driverRevision, inputs, source)
}
