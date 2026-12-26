// Unmodified Release build. Only the disposable package entrypoint and test form are adapted.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { appendFileSync, copyFileSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { helper, winBin } from '../../rc4/host/guard.mjs'
import { measurePlus, measureTools, payload } from '../../rc4/host/plus.mjs'
import { run, runtime, sha } from '../../rc4/host/runtime.mjs'
import { features } from './request.mjs'

const harness = ['desktop', 'paths', 'programs', 'dsh-mcp'].map(n => `bench/harness/${n}.mjs`)
const fixture = 'bench/fast-control/interference/Fixture03.cs'
const sources = [
  ...harness, fixture, 'bench/rc4/abba/plan.mjs', 'fast-control/guard/policy.mjs',
  ...['plus', 'guard', 'guest-probes', 'runtime', 'scenarios'].map(n => `bench/rc4/host/${n}.mjs`),
  ...['t1-guard', 't1-scene'].map(n => `bench/fast-control/interference/lab-unattended/${n}.mjs`),
  ...['guard05-contract', 'guard05-verdict', 'prepared-a', 'focus-verdict'].map(n => `bench/fast-control/lab/${n}.mjs`),
  ...['guest', 'request', 'receipt', 'scene'].map(n => `bench/fast-control/verify031/${n}.mjs`),
]

// Restrict changes to the archived test target, never the checkout or provider.
export function formSource(source, feature) {
  assert.ok(features.includes(feature))
  const button = 'MakeButton("submitB", "B确认提交", 20, 80, delegate { }, mainForm);'
  assert.equal(source.split(button).length, 2)
  const pulse = 'Emit("pulse", "Sample", role, Handle, Handle, null, fg);'
  assert.equal(source.split(pulse).length, 2)
  const probe = [
    "IntPtr popup = GetWindow(Handle, 6);",
    "var nameBuffer = new StringBuilder(128);",
    "GetClassName(popup, nameBuffer, nameBuffer.Capacity);",
    "string diagnostic = \",\\\"popupClass\\\":\" + Q(nameBuffer.ToString()) + \",\\\"popupSame\\\":\" + Flag(popup == Handle) + \",\\\"popupVisible\\\":\" + Flag(IsWindowVisible(popup)) + \",\\\"rootIsSelf\\\":\" + Flag(GetAncestor(Handle,3)==Handle) + \",\\\"rootIsForeground\\\":\" + Flag(GetAncestor(fg,3)==Handle);",
    "Emit(\"pulse\", \"Sample\", role, Handle, Handle, diagnostic, fg);",
  ].join('\n')
  source = source.replace(pulse, probe).replace('const int GA_ROOT = 2;',
    '[DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder s, int count); const int GA_ROOT = 2;')
  if (feature === 'missing-receipt') return source
  if (feature === 'delayed') {
    const event = 'Emit(name, "TextChanged",'
    assert.equal(source.split(event).length, 2)
    source = source.replace(event, 'extra += ",\\"nameReady\\":" + Flag(box.AccessibleName == "textB");\n            ' + event)
  }
  return source.replace(button, [
    'MakeButton("submitB", "B确认提交", 20, 80, delegate { status.Text = "ok-" + textB.Text; }, mainForm);',
    ...(feature === 'delayed' ? [
      'textB.AccessibleName = "pending";',
      // Start the fixture clock at request issuance, not during the slow provider/desktop probes.
      'string start = System.IO.Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "../../../form-request.json");',
      'ulong due = 0;',
      'lateTimer = new Timer { Interval = 50 };',
      'lateTimer.Tick += delegate {',
      '    if (due == 0) { if (System.IO.File.Exists(start)) due = NowTick() + 3000; return; }',
      '    if (NowTick() < due) return;',
      '    lateTimer.Stop(); textB.AccessibleName = "textB";',
      '};',
      'lateTimer.Start();',
    ] : []),
  ].join('\n        '))
}

function buildCandidate(repo, temp, revision, log, feature) {
  const cwd = join(temp, 'plus'), tar = join(temp, 'tracked.tar')
  mkdirSync(cwd)
  run('git', ['archive', '--format=tar', '--output=' + tar, revision, '--', 'package.json', 'package-lock.json',
    'cordis.patch.yml', 'icon.svg', 'dev/cua-mcp.patch.yml', 'locale', 'scripts', 'fast-control',
    'upstream/computer-use/cua-windows', 'bench/fast-control/verify031/adapter.mjs', ...sources], { cwd: repo })
  run('tar.exe', ['-xf', tar, '-C', cwd])
  const names = readdirSync(cwd, { recursive: true }).filter(n => !lstatSync(join(cwd, n)).isDirectory()).sort()
  const hashes = () => Object.fromEntries(names.map(n => {
    assert.ok(lstatSync(join(cwd, n)).isFile())
    return [n, sha(join(cwd, n))]
  }))
  const inputs = hashes()
  const env = { ...process.env, RestoreLockedMode: 'true', DOTNET_CLI_TELEMETRY_OPTOUT: '1',
    RestoreSources: process.env.NUGET_PACKAGES || join(process.env.USERPROFILE, '.nuget/packages'),
    npm_config_logs_max: '0', npm_config_update_notifier: 'false' }
  function compile(exe, args) {
    const r = spawnSync(exe, args, { cwd, env, encoding: 'utf8', windowsHide: true, timeout: 180000 })
    const output = [exe, ...args, r.stdout, r.stderr, r.error?.message, 'exit=' + r.status, ''].join('\n')
    appendFileSync(log, output.replace(/(Users[\\/]+)[^\\/\n]+/gi, '$1<REDACTED>'))
    if (r.error) throw r.error
    assert.equal(r.status, 0, 'offline build failed; see build.log')
  }
  compile('cmd.exe', ['/d', '/c', 'npm', 'ci', '--offline', '--legacy-peer-deps', '--ignore-scripts', '--no-audit', '--no-fund'])
  compile(process.execPath, ['scripts/build.mjs'])
  assert.deepEqual(hashes(), inputs)
  const manifest = join(cwd, 'package.json')
  const pkg = JSON.parse(readFileSync(manifest, 'utf8'))
  assert.equal(pkg.exports['.'], './lib/windows.js')
  pkg.exports['.'] = './lib/adapter.mjs'
  copyFileSync(join(cwd, 'bench/fast-control/verify031/adapter.mjs'), join(cwd, 'lib/adapter.mjs'))
  writeFileSync(manifest, JSON.stringify(pkg))
  const target = join(cwd, fixture)
  writeFileSync(target, formSource(readFileSync(target, 'utf8'), feature))
  return measurePlus(temp, revision, inputs, 'clean-head')
}

export function pack(repo, temp, archive, log, report) {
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
  report.linkTools = measureTools(root)
  files.push(...Object.keys(report.linkTools))
  for (const file of files) assert.ok(lstatSync(join(root, file)).isFile())
  const { id, feature, revision } = report
  const build = report.build = buildCandidate(repo, temp, revision, log, feature)
  const adapter = report.adapter = sha(join(temp, 'plus/lib/adapter.mjs'))
  report.target = sha(join(temp, 'plus', fixture))
  writeFileSync(join(temp, 'measurement.json'), JSON.stringify({ id, feature, revision, build, adapter, runtime: report.runtime }))
  const extra = [...payload.map(f => 'plus/' + f), 'plus/lib/adapter.mjs', 'measurement.json']
  run('tar.exe', ['-cf', archive, '-C', root, ...files, '-C', temp, ...extra, '-C', join(temp, 'plus'), ...sources])
  assert.deepEqual(run('tar.exe', ['-tf', archive]).split(/\r?\n/), [...files, ...extra, ...sources])
  report.archive = sha(archive)
}
