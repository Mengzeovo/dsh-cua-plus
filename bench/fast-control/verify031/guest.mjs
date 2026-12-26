// Run by the lab controller only, from a hash-checked disposable directory.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { checkDoctor, checkProvider, version } from '../../rc4/host/guard.mjs'
import { desktop, processes, ps, sampleProvider } from '../../rc4/host/guest-probes.mjs'
import { emit, run, runtime, sha } from '../../rc4/host/runtime.mjs'
import { t1SessionMatcher } from '../../rc4/host/scenarios.mjs'
import { launcher, measurePlus, measureTools, offlineEnv, plusExe, plusPatch } from '../../rc4/host/plus.mjs'
import { runForm } from './scene.mjs'
import { verifyForm } from './receipt.mjs'
import { features } from './request.mjs'

const [id, digest] = process.argv.slice(2)
const env = process.env
const root = resolve(import.meta.dirname, '../../..')
const receipt = { id, machine: env.COMPUTERNAME, node: process.version, scratch: root, ok: false }

function session() {
  return ps([
    '$sid=(Get-Process -Id $PID).SessionId',
    `$busy=@(Get-Process node,dsh-cua-windows,dsh-cua-fixture,dsh-cua-fixture03,"DeepSeek Harness" -ErrorAction SilentlyContinue | Where-Object Id -ne ${process.pid} | Select-Object Id,ProcessName)`,
    '@{vm=(Get-CimInstance Win32_ComputerSystem).Manufacturer;sid=$sid;shell=[bool](Get-Process explorer | Where-Object SessionId -eq $sid);busy=$busy}',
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
  assert.ok(features.includes(receipt.feature))
  const home = join(root, 'home')
  assert.ok(!existsSync(home))
  mkdirSync(home)
  for (const key of Object.keys(env)) if (/^(DSH_|ELECTRON_|NODE_OPTIONS$|NODE_PATH$)/i.test(key)) delete env[key]
  Object.assign(env, { DSH_HOME: home, DSH_CUA_HOME: home, DSH_INSTALL_ROOT: root, DSH_CUA_ENV: 'vm', DSH_CUA_VARIANT: id })
  receipt.linkTools = measureTools(root)
  for (const key of Object.keys(env)) if (/^(PNPM_|NPM_|XDG_|COREPACK_|NODE_COMPILE_CACHE$)/i.test(key)) delete env[key]
  Object.assign(env, offlineEnv(home))
  for (const dir of [env.TEMP, env.LOCALAPPDATA, env.APPDATA, env.PNPM_HOME]) mkdirSync(dir)
  receipt.build = measurePlus(root, receipt.revision, manifest.build.inputs, 'clean-head')
  assert.deepEqual(receipt.build, manifest.build)
  const expectedPath = join(root, 'plus', plusExe)
  const expectedPatch = join(root, 'plus', plusPatch)
  env.DSH_CUA_PATCH = expectedPatch
  env.DSH_CUA_PLUS_DIR = join(root, 'plus')
  assert.equal(sha(join(root, 'plus/lib/adapter.mjs')), manifest.adapter)
  process.chdir(join(root, 'bench'))
  const { dshCli, dshExe, dshHome } = await import('../../harness/paths.mjs')
  assert.equal(dshHome, home)
  assert.equal(dshExe, join(root, 'DeepSeek Harness.exe'))
  const t1FixtureExe = join(root, 'bench/tmp/bin', 'dsh-cua-fixture03.exe')
  receipt.launch = { dshExe, dshCli, home, profile: 'cua-mcp', patch: expectedPatch, allowed: [t1FixtureExe] }
  receipt.session = session()
  receipt.desktop = await desktop()
  checkDoctor({ ...receipt, feature: 'doctor', ready: true })
  receipt.os = ps(['(Get-CimInstance Win32_OperatingSystem).Version'])
  assert.ok(Number(receipt.os.split('.')[2]) >= 22000)
  receipt.runtime = runtime(root)
  assert.deepEqual(receipt.runtime, manifest.runtime)
  const dsh = run(dshExe, ['--expose-internals', dshCli, '--version'], { env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 30000 })
  receipt.dsh = dsh
  assert.equal(dsh, version)
  const config = key => run(dshExe, ['--expose-internals', join(root, launcher), 'config', 'get', key],
    { env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 30000 })
  receipt.linkConfig = { offline: config('offline'), store: config('store-dir'), cache: config('cache-dir'),
    notifier: config('update-notifier'), ignoreScripts: config('ignore-scripts') }
  assert.equal(receipt.linkConfig.notifier, 'false')
  assert.equal(receipt.linkConfig.ignoreScripts, 'true')
  assert.equal(receipt.linkConfig.offline, 'true')
  assert.equal(resolve(receipt.linkConfig.store), join(home, 'store'))
  assert.equal(resolve(receipt.linkConfig.cache), join(home, 'cache'))
  const { connectCua } = await import('../../harness/dsh-mcp.mjs')
  const trackedFixtures = []
  const allowApps = [t1SessionMatcher(t1FixtureExe, trackedFixtures, () => processes().fixtures)]
  const cua = await connectCua({ allowApps })
  try {
    const result = await cua.run('inspect(JSON.stringify(await cua.getCapabilities()))', 'Verify isolated Windows capabilities')
    const caps = JSON.parse(result.text.split('\n')[0])
    receipt.samples = []
    function trackFixtures(list) {
      assert.ok(Array.isArray(list))
      trackedFixtures.splice(0, trackedFixtures.length, ...list)
    }
    async function recheck(pid) {
      const { live, desktop } = await sampleProvider({ shellWitness: true })
      const p = { ...caps, dsh, patch: receipt.launch.patch, ...live, desktop }
      receipt.samples.push(p)
      const server = checkProvider(p, expectedPath, expectedPatch)
      assert.equal(sha(expectedPath), receipt.build.exe)
      assert.equal(sha(expectedPatch), receipt.build.patch)
      assert.equal(sha(join(root, 'plus/lib/windows.js')), receipt.build.js)
      const protocol = 'native/bin/win-x64/CuaProtocol.dll'
      p.protocol = sha(join(root, 'plus', protocol))
      assert.equal(p.protocol, receipt.build.files[protocol])
      assert.deepEqual(live.foreign, [])
      const expected = [...trackedFixtures].sort((x, y) => x.ProcessId - y.ProcessId)
      const actual = [...live.fixtures].sort((x, y) => x.ProcessId - y.ProcessId)
      const exe = t1FixtureExe
      assert.ok(expected.every(f => f.ExecutablePath === exe && Number.isSafeInteger(f.ProcessId)))
      assert.deepEqual(actual, expected)
      if (pid != null) assert.ok(expected.some(f => f.ProcessId === pid), 'active fixture is not tracked')
      assert.ok(live.hosts.every(h => h.path === dshExe && (!h.patch || h.patchMatched)))
      const hosts = live.hosts.filter(h => h.parent === process.pid && h.profile)
      assert.equal(hosts.length, 1, 'not the isolated cua-mcp processes')
      assert.deepEqual(live.hosts.filter(h => h.profile), hosts)
      assert.ok(hosts.every(h => h.patch && h.patchMatched))
      if (!receipt.provider) receipt.provider = { server, host: hosts[0] }
      const host = hosts.find(h => h.pid === receipt.provider.host.pid)
      assert.deepEqual(receipt.provider, { server, host })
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
    await runForm({ cua: sceneCua, id, receipt, recheck, trackFixtures })
    await recheck()
    assert.deepEqual(cua.elicitations.map(e => e.result), [{ action: 'accept', content: { decision: 'Allow for this session' } }])
    receipt.verdict = verifyForm(receipt.feature, id, receipt.form)
  } finally {
    receipt.grants = cua.elicitations.map(e => e.result.action)
    receipt.close = await cua.close()
  }
  receipt.end = await desktop()
  receipt.finalSession = session()
  checkDoctor({ ...receipt, session: receipt.finalSession, desktop: receipt.end, feature: 'doctor', ready: true })
}

try {
  await verify()
  receipt.ok = true
} catch (error) { receipt.error = error.stack }
emit(receipt)
