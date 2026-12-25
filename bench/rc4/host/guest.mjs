// Run by the lab controller only, from a hash-checked disposable directory.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { checkDesktop, checkDoctor, checkProvider, helper, version } from './guard.mjs'
import { emit, run, runtime, sha } from './runtime.mjs'
import { launchAllowed, scenario, t1SessionMatcher } from './scenarios.mjs'

const [id, digest] = process.argv.slice(2)
const env = process.env
const root = resolve(import.meta.dirname, '../../..')
const receipt = { id, machine: env.COMPUTERNAME, node: process.version, scratch: root, ok: false }
const ps = code => JSON.parse(run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
  `$ErrorActionPreference='Stop'; ${code.join('; ')} | ConvertTo-Json -Compress -Depth 5`], { timeout: 30000 }))
let sample = 0
async function desktop() {
  // Bypass the benchmark's 10s memoisation for each pre-input observation.
  const d = (await import(`../../harness/desktop.mjs?read=${++sample}`)).desktopState()
  checkDesktop(d)
  return d
}

function session() {
  return ps([
    '$sid=(Get-Process -Id $PID).SessionId',
    `$busy=@(Get-Process node,dsh-cua-windows,dsh-cua-fixture,"DeepSeek Harness" -ErrorAction SilentlyContinue | Where-Object Id -ne ${process.pid} | Select-Object Id,ProcessName)`,
    '@{vm=(Get-CimInstance Win32_ComputerSystem).Manufacturer;sid=$sid;shell=[bool](Get-Process explorer | Where-Object SessionId -eq $sid);busy=$busy}',
  ])
}

function environment(edge) {
  return ps([
    `Add-Type -Namespace Lab -Name Display -MemberDefinition '[DllImport("shcore.dll")] public static extern int GetScaleFactorForDevice(int device);'`,
    '$display=@(Get-CimInstance Win32_VideoController | Where-Object CurrentHorizontalResolution | Select-Object CurrentHorizontalResolution,CurrentVerticalResolution)',
    `@{os=(Get-CimInstance Win32_OperatingSystem).Version;display=$display;scalePercent=[Lab.Display]::GetScaleFactorForDevice(0);edge=(Get-Item -LiteralPath '${edge}').VersionInfo.ProductVersion}`,
  ])
}

function processes() {
  return ps([
    `$all=@(Get-CimInstance Win32_Process -Filter "Name='dsh-cua-windows.exe' OR Name='DeepSeek Harness.exe' OR Name='dsh-cua-fixture.exe' OR Name='dsh-cua-fixture03.exe' OR Name='node.exe'")`,
    '$helpers=@($all | Where-Object Name -eq dsh-cua-windows.exe | ForEach-Object { @{path=$_.ExecutablePath;pid=$_.ProcessId;start=[string]$_.CreationDate.Ticks;server=($_.CommandLine -like "*--shared-server*")} })',
    ` $hosts=@($all | Where-Object Name -eq 'DeepSeek Harness.exe' | ForEach-Object {
      $matchPatch = $env:DSH_CUA_PATCH -and $_.CommandLine -match ('\\s--patch\\s+"?' + [regex]::Escape($env:DSH_CUA_PATCH) + '"?$')
      @{path=$_.ExecutablePath;pid=$_.ProcessId;parent=$_.ParentProcessId;start=[string]$_.CreationDate.Ticks;
        profile=($_.CommandLine -like '*--profile cua-mcp*');patch=($_.CommandLine -like '*--patch*');patchMatched=$matchPatch}
    })`,
    '$fixtures=@($all | Where-Object { $_.Name -eq "dsh-cua-fixture.exe" -or $_.Name -eq "dsh-cua-fixture03.exe" } | Select-Object ProcessId,ExecutablePath)',
    `$foreign=@($all | Where-Object { $_.Name -eq 'node.exe' -and $_.ProcessId -ne ${process.pid} } | Select-Object -ExpandProperty ProcessId)`,
    '@{helpers=$helpers;hosts=$hosts;fixtures=$fixtures;foreign=$foreign}',
  ])
}

async function verify() {
  assert.match(id, /^rc4-[0-9a-f]{8}-[0-9a-f]{4}$/)
  assert.equal(root, resolve(env.LOCALAPPDATA, id))
  assert.equal(receipt.machine, 'DSH-CUA-WIN11')
  assert.equal(env.DSH_CUA_ALLOW_INPUT, undefined)
  assert.equal(env.DSH_CUA_ALLOW_LOCKED, undefined)
  receipt.archive = sha(join(root, 'bundle.tar'))
  assert.equal(receipt.archive, digest)
  const manifest = JSON.parse(readFileSync(join(root, 'measurement.json'), 'utf8'))
  assert.equal(manifest.id, id)
  receipt.revision = manifest.revision
  receipt.feature = manifest.feature
  const mode = scenario(receipt.feature)
  const { keyboard, plus } = mode
  const dpi = Boolean(mode.dpi || receipt.feature === 'plus-dpi')
  const uwp = Boolean(mode.uwp)
  if (mode.partition === '11') {
    assert.deepEqual(manifest.calibration, mode)
    receipt.calibration = mode
  }
  if (uwp) receipt.resolveBuild = manifest.resolveBuild
  let expectedPath = join(root, helper), expectedPatch = null
  const home = join(root, 'home')
  assert.ok(!existsSync(home))
  mkdirSync(home)
  for (const key of Object.keys(env)) if (/^(DSH_|ELECTRON_|NODE_OPTIONS$|NODE_PATH$)/i.test(key)) delete env[key]
  Object.assign(env, { DSH_HOME: home, DSH_CUA_HOME: home, DSH_INSTALL_ROOT: root, DSH_CUA_ENV: 'vm', DSH_CUA_VARIANT: id })
  if (plus) {
    const { measurePlus, measureTools, offlineEnv, plusExe, plusPatch } = await import('./plus.mjs')
    receipt.linkTools = measureTools(root)
    for (const key of Object.keys(env)) if (/^(PNPM_|NPM_|XDG_|COREPACK_|NODE_COMPILE_CACHE$)/i.test(key)) delete env[key]
    Object.assign(env, offlineEnv(home))
    for (const dir of [env.TEMP, env.LOCALAPPDATA, env.APPDATA, env.PNPM_HOME]) mkdirSync(dir)
    receipt.build = measurePlus(root, receipt.revision, manifest.build.inputs, mode.backendRevision)
    if (mode.probe) receipt.build.probe = manifest.build.probe
    assert.deepEqual(receipt.build, manifest.build)
    expectedPath = join(root, 'plus', plusExe)
    expectedPatch = join(root, 'plus', plusPatch)
    env.DSH_CUA_PATCH = expectedPatch
    env.DSH_CUA_PLUS_DIR = join(root, 'plus')
  }
  process.chdir(join(root, 'bench'))
  const { dshCli, dshExe, dshHome, browserPath } = await import('../../harness/paths.mjs')
  const { nativeFixtureExe } = await import('../../harness/native-fixture.mjs')
  assert.equal(dshHome, home)
  assert.equal(dshExe, join(root, 'DeepSeek Harness.exe'))
  const t1FixtureExe = join(root, 'bench/tmp/bin', 'dsh-cua-fixture03.exe')
  receipt.launch = { dshExe, dshCli, home, profile: 'cua-mcp', patch: env.DSH_CUA_PATCH ?? null, allowed: launchAllowed(mode, nativeFixtureExe, t1FixtureExe) }
  receipt.session = session()
  receipt.desktop = await desktop()
  checkDoctor({ ...receipt, feature: 'doctor', ready: true })
  receipt.environment = environment(browserPath('edge'))
  assert.ok(receipt.environment.display.length && receipt.environment.scalePercent > 0 && receipt.environment.edge)
  assert.ok(Number(receipt.environment.os.split('.')[2]) >= 22000)
  receipt.runtime = runtime(root)
  assert.deepEqual(receipt.runtime, manifest.runtime)
  const dsh = run(dshExe, ['--expose-internals', dshCli, '--version'], { env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 30000 })
  receipt.dsh = dsh
  assert.equal(dsh, version)
  if (plus) {
    const { launcher } = await import('./plus.mjs')
    const config = key => run(dshExe, ['--expose-internals', join(root, launcher), 'config', 'get', key],
      { env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 30000 })
    receipt.linkConfig = { offline: config('offline'), store: config('store-dir'), cache: config('cache-dir'),
      notifier: config('update-notifier'), ignoreScripts: config('ignore-scripts') }
    assert.equal(receipt.linkConfig.notifier, 'false')
    assert.equal(receipt.linkConfig.ignoreScripts, 'true')
    assert.equal(receipt.linkConfig.offline, 'true')
    assert.equal(resolve(receipt.linkConfig.store), join(home, 'store'))
    assert.equal(resolve(receipt.linkConfig.cache), join(home, 'cache'))
  }
  const { connectCua } = await import('../../harness/dsh-mcp.mjs')
  const pair = mode.v030T1 || mode.v030Guard05 || mode.v030Focus
  const scene = mode.v030Focus ? (await import('../../fast-control/lab/focus-scene.mjs')).runFocus
    : mode.v030Guard05 ? (await import('../../fast-control/lab/guard05-scene.mjs')).runGuard05
    : mode.v030T1 ? (await import('../../fast-control/interference/lab-unattended/t1-scene.mjs')).runT1
    : uwp ? (await import('../uwp/adapter.mjs')).run
    : mode.mouse ? (await import('../mouse/scenario.mjs')).run
    : mode.recipient ? (await import('../keyboard/recipient.mjs')).runRecipient
    : keyboard ? (await import('../keyboard/scenario.mjs')).run
    : dpi ? (await import('../dpi/scenario.mjs')).run
    : (await import('./native.mjs')).smoke
  const trackedFixtures = []
  const allowApps = pair
    ? [t1SessionMatcher(t1FixtureExe, trackedFixtures, () => processes().fixtures)]
    : uwp
      ? [/dsh-cua-fixture/i, new RegExp(`\\bUWP ${id}\\?`)]
      : [/dsh-cua-fixture/i]
  const cua = await connectCua({ allowApps })
  try {
    const result = await cua.run('inspect(JSON.stringify(await cua.getCapabilities()))', 'Verify isolated Windows capabilities')
    const caps = JSON.parse(result.text.split('\n')[0])
    receipt.samples = []
    let peerCaps
    function trackFixtures(list) {
      assert.ok(pair && Array.isArray(list))
      trackedFixtures.splice(0, trackedFixtures.length, ...list)
    }
    async function recheck(pid) {
      const live = processes()
      const p = { ...caps, dsh, patch: receipt.launch.patch, ...live, desktop: await desktop() }
      receipt.samples.push(p)
      const server = checkProvider(p, expectedPath, expectedPatch)
      if (plus) {
        if (mode.mouse) assert.ok(p.methods.includes('toggleMouse') && p.methods.includes('mouseMove'))
        if (mode.matrix) for (const name of ['pressKey', 'typeText', 'drag']) assert.ok(p.methods.includes(name))
        if (keyboard) assert.ok(p.methods.includes('sendKeyEvent') && p.methods.includes('click'))
        assert.equal(sha(expectedPath), receipt.build.exe)
        assert.equal(sha(expectedPatch), receipt.build.patch)
        assert.equal(sha(join(root, 'plus/lib/windows.js')), receipt.build.js)
        if (mode.v030Guard05 || mode.v030Focus) {
          const protocol = 'native/bin/win-x64/CuaProtocol.dll'
          p.protocol = sha(join(root, 'plus', protocol))
          assert.equal(p.protocol, receipt.build.files[protocol])
        }
      }
      assert.deepEqual(live.foreign, [])
      if (pair) {
        const expected = [...trackedFixtures].sort((x, y) => x.ProcessId - y.ProcessId)
        const actual = [...live.fixtures].sort((x, y) => x.ProcessId - y.ProcessId)
        const exe = t1FixtureExe
        assert.ok(expected.every(f => f.ExecutablePath === exe && Number.isSafeInteger(f.ProcessId)))
        assert.deepEqual(actual, expected)
        if (pid != null) assert.ok(expected.some(f => f.ProcessId === pid), 'active fixture is not tracked')
      } else {
        assert.deepEqual(live.fixtures, pid ? [{ ProcessId: pid, ExecutablePath: nativeFixtureExe }] : [])
      }
      assert.ok(live.hosts.every(h => h.path === dshExe && (!h.patch || (plus && h.patchMatched))))
      const hosts = live.hosts.filter(h => h.parent === process.pid && h.profile)
      assert.equal(hosts.length, peerCaps ? 2 : 1, 'not the isolated cua-mcp processes')
      assert.deepEqual(live.hosts.filter(h => h.profile), hosts)
      assert.ok(hosts.every(h => h.patch === plus))
      if (!receipt.provider) receipt.provider = { server, host: hosts[0] }
      const host = hosts.find(h => h.pid === receipt.provider.host.pid)
      assert.deepEqual(receipt.provider, { server, host })
      if (peerCaps) {
        assert.deepEqual(checkProvider({ ...p, ...peerCaps }, expectedPath, expectedPatch), server)
        const peer = hosts.find(h => h.pid !== host.pid)
        assert.ok(peer && peer.start && peer.patchMatched)
        if (!receipt.peerHost) receipt.peerHost = peer
        assert.deepEqual(receipt.peerHost, peer)
      }
    }
    async function withPeer(pid, probe) {
      assert.ok((mode.recipient || mode.mixed || mode.probe) && !receipt.peerHost && !peerCaps)
      await recheck(pid)
      const peer = await connectCua({ allowApps: [/dsh-cua-fixture/i], home })
      try {
        const call = await peer.run('inspect(JSON.stringify(await cua.getCapabilities()))', 'Check second connection')
        receipt.peerCaps = peerCaps = JSON.parse(call.text.split('\n')[0])
        assert.ok(peerCaps.methods.includes('sendKeyEvent'))
        await recheck(pid)
        await probe(peer)
        receipt.peerGrants = peer.elicitations.map(e => e.result.action)
        assert.deepEqual(receipt.peerGrants, ['accept'])
        await recheck(pid)
      } finally {
        const closed = await peer.close()
        if (mode.mixed) receipt.mouse.close = closed
        peerCaps = undefined
      }
      await recheck(pid)
    }
    await recheck()
    let settledFirstTree = false
    const sceneCua = {
      ...cua,
      async run(code, description, timeoutMs) {
        const out = await cua.run(code, description, timeoutMs)
        if (!settledFirstTree && typeof code === 'string' && code.includes('getAccessibilityTree') && !code.includes('found.waitControl')) {
          settledFirstTree = true
          // Windows UIA/TSF emits a one-time synthetic WM_KEYUP (VK=0xB9) on the first WinForms
          // tree read in a fresh helper process (observed identically on built-in 0.3.0-rc.4).
          // Wait >2000 ms once so checkDesktop remains strict without retries.
          await delay(2500)
        }
        return out
      },
    }
    await scene({ cua: sceneCua, id, receipt, recheck, withPeer, trackFixtures })
    await recheck()
    receipt.grants = cua.elicitations.map(e => e.result.action)
    if (uwp) assert.deepEqual(receipt.grants, ['accept', 'accept'])
    else if (pair) {
      assert.deepEqual(receipt.grants, ['accept'])
      assert.deepEqual(cua.elicitations[0].result.content, { decision: 'Allow for this session' })
    } else if (!dpi) assert.deepEqual(receipt.grants, ['accept'])
    if (mode.v030Guard05) {
      const { checkGuard05Run } = await import('../../fast-control/lab/guard05-verdict.mjs')
      receipt.guard05.verdict = checkGuard05Run(receipt, mode)
    } else if (mode.v030Focus) {
      const { checkFocusRun } = await import('../../fast-control/lab/focus-verdict.mjs')
      receipt.focus.verdict = checkFocusRun(receipt, mode)
    }
  } finally {
    // Keep only the outcome even when application binding failed before the first action.
    if (pair) receipt.grants = cua.elicitations.map(e => e.result.action)
    await cua.close()
  }
  receipt.end = await desktop()
  receipt.finalSession = session()
  checkDoctor({ ...receipt, session: receipt.finalSession, desktop: receipt.end, feature: 'doctor', ready: true })
}

try {
  await verify()
  // Keep authorization and final session evidence even when all stable images matched their bounds.
  if (receipt.feature === 'plus-dpi') {
    assert.deepEqual(receipt.grants, ['accept'])
    const { checkDpi } = await import('../dpi/guard.mjs')
    receipt.dpi.summary = checkDpi(receipt)
  } else if (receipt.feature === 'v022-dpi') {
    assert.deepEqual(receipt.grants, ['accept'])
    const { analyzeDpi } = await import('../dpi/guard.mjs')
    const parts = analyzeDpi(receipt)
    assert.ok(parts.screens.length === 3 && parts.drag.length === 3 && parts.resize.during > 0 && parts.resize.recovered)
    receipt.dpi.summary = { ...parts, waivedStableMismatch: !parts.covered }
  }
  const mode = scenario(receipt.feature)
  receipt.ok = mode.v030Guard05 ? receipt.guard05?.verdict?.functionalOk === true
    : mode.v030Focus ? receipt.focus?.verdict?.functionalOk === true
    : mode.v030T1 ? receipt.t1?.ok === true : (!mode.keyboard || Object.values((mode.mouse ? receipt.mouse : mode.recipient ? receipt.recipient : receipt.keyboard).verdict).every(Boolean))
} catch (error) { receipt.error = error.stack }
emit(receipt)
