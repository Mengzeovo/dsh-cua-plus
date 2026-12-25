import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, posix, relative, resolve, win32 } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import test from 'node:test'
import { scenario, v030ExtraSources, launchAllowed } from '../../rc4/host/scenarios.mjs'
import { helper, winBin } from '../../rc4/host/guard.mjs'
import { assertStepResult, checkT1Progress, tokenHash } from '../interference/lab-unattended/t1-guard.mjs'
import { checkV030EvidenceFiles, verifyEvidenceDir } from './replay.mjs'

const wt = resolve(import.meta.dirname, '../../..')
const tmpRoot = join(wt, 'bench/fast-control/lab/.tmp-entry-tests')
test.after(() => rmSync(tmpRoot, { recursive: true, force: true }))

function relPosix(p) { return p.split('\\').join('/') }

function stageFilesFor(mode) {
  return [
    'bench/fixtures/win/Fixture.cs', 'bench/rc4/host/native.mjs',
    ...['desktop', 'paths', 'dsh-mcp', 'programs', 'native-fixture'].map(x => 'bench/harness/' + x + '.mjs'),
    'bench/rc4/abba/plan.mjs',
    ...['guest', 'guest-probes', 'runtime', 'guard', 'scenarios'].map(x => 'bench/rc4/host/' + x + '.mjs'),
    'bench/rc4/host/plus.mjs',
    ...v030ExtraSources(mode),
  ]
}

function assertBundleClosure(sources, stageDir, extraGuestDynamic) {
  const set = new Set(sources)
  const mustHave = rel => { if (!set.has(rel)) throw new Error('bundle missing required file: ' + rel) }
  mustHave('bench/rc4/host/guest.mjs')
  for (const m of extraGuestDynamic) {
    mustHave(posix.normalize(posix.join('bench/rc4/host', m)))
  }
  for (const file of sources) {
    if (!file.endsWith('.mjs')) continue
    const text = readFileSync(join(stageDir, file), 'utf8')
    const re = /(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"](\.[^'"]+)['"]/g
    let match
    while ((match = re.exec(text))) {
      const resolved = posix.normalize(posix.join(posix.dirname(file), match[1]))
      assert.ok(set.has(resolved), `${file} imports ${match[1]} -> ${resolved} missing from guest tar sources`)
    }
  }
}

function buildFakeDsh(root) {
  const modules = 'resources/app.asar.unpacked/dsh/node_modules'
  const nativeFiles = readdirSync(join(root, winBin)).filter(f => f.endsWith('.dll')).map(f => `${winBin}/${f}`)
  void nativeFiles
  const pkgNames = ['@deepseek-ai/dsh-session-log-export/node_modules/fflate', '@deepseek-ai/libreoffice-kit', '@deepseek-ai/libreoffice-kit-win32-x64', '@swc/helpers', 'base64-js', 'brotli', 'clone', 'dfa', 'fast-deep-equal', 'fflate', 'fontkit', 'pako', 'restructure', 'saxes', 'tiny-inflate', 'unicode-properties', 'unicode-trie', 'xmlchars']
  const staticFiles = ['DeepSeek Harness.exe', 'icudtl.dat', 'ffmpeg.dll', 'snapshot_blob.bin', 'v8_context_snapshot.bin', 'resources/app.asar', helper, helper + '.config',
    ...pkgNames.map(n => `${modules}/${n}/package.json`),
    ...['node-addon-require-builtin-win32-x64-msvc/prebuilt/win32-x64-msvc-napi-v9.node', 'fast-deep-equal/index.js', 'fast-deep-equal/es6/index.js', 'koffi/package.json', 'koffi/index.js', 'koffi/index.cjs', 'koffi/src/koffi/src/static.js', 'koffi/src/koffi/src/static.cjs', 'koffi/src/koffi/index.js', 'koffi/src/koffi/index.cjs', 'koffi/src/koffi/indirect.cjs', 'koffi/src/koffi/indirect.js', '@koromix/koffi-win32-x64/index.js', '@koromix/koffi-win32-x64/package.json', '@koromix/koffi-win32-x64/win32_x64/koffi.node'].map(f => `${modules}/${f}`),
  ]
  const sharpDir = join(root, modules, '@img/sharp-win32-x64/lib')
  mkdirSync(sharpDir, { recursive: true })
  for (const f of ['sharp.node', 'libsharp.dll']) writeFileSync(join(sharpDir, f), 'fake')
  staticFiles.push(...readdirSync(sharpDir).map(f => `${modules}/@img/sharp-win32-x64/lib/${f}`))
  for (const f of staticFiles) {
    mkdirSync(dirname(join(root, f)), { recursive: true })
    if (!existsSync(join(root, f))) writeFileSync(join(root, f), 'fake-dsh-file')
  }
}

let caseSeq = 0
function makeSandbox(feature) {
  caseSeq++
  const base = join(tmpRoot, `case-${process.pid}-${caseSeq}`)
  rmSync(base, { recursive: true, force: true })
  const stage = join(base, 'stage'), main = join(base, 'main'), fakeDsh = join(base, 'fake-dsh')
  const mode = scenario(feature)
  for (const f of [...new Set([...stageFilesFor(mode), 'bench/rc4/host/verify.mjs', 'bench/fast-control/interference/lab-unattended/t1-guard.mjs'])]) {
    mkdirSync(dirname(join(stage, f)), { recursive: true })
    copyFileSync(join(wt, f), join(stage, f))
  }
  const driverPath = join(main, '.agents/skills/verify-dsh-cua-plus/verify.mjs')
  mkdirSync(dirname(driverPath), { recursive: true })
  writeFileSync(driverPath, '// dummy offline driver placeholder')
  mkdirSync(join(fakeDsh, winBin), { recursive: true })
  writeFileSync(join(fakeDsh, winBin, 'dummy-native.dll'), 'dll')
  writeFileSync(join(fakeDsh, 'node.exe'), 'node-placeholder')
  buildFakeDsh(fakeDsh)
  return { base, stage, main, fakeDsh, mode }
}

function runOrchestrator(feature, overrides = {}) {
  const sb = makeSandbox(feature)
  const callsLog = join(sb.base, 'calls.log')
  const sourcesJson = join(sb.base, 'sources.json')
  const preloader = join(wt, 'bench/fast-control/lab/test-support/entry-preloader.mjs')
  const env = { ...process.env,
    DSH_NODE_EXECUTABLE: join(sb.fakeDsh, 'node.exe'),
    OFFLINE_STUB_DIR: join(wt, 'bench/fast-control/lab/test-support'),
    OFFLINE_MAIN: sb.main,
    OFFLINE_CALLS_LOG: callsLog,
    OFFLINE_CAPTURE_SOURCES: sourcesJson,
    OFFLINE_SCENARIO_KIND: sb.mode.labKind,
    ...overrides,
  }
  delete env.DSH_CUA_ALLOW_INPUT
  delete env.DSH_CUA_ALLOW_LOCKED
  const r = spawnSync(process.execPath, ['--import', pathToFileURL(preloader).href, join(sb.stage, 'bench/rc4/host/verify.mjs'), feature], { cwd: sb.stage, env, encoding: 'utf8', timeout: 60000 })
  return { sb, r, callsLog, sourcesJson }
}

test('真实入口 verify.mjs：无效模式到场景拒绝，不出现模块解析错误或提前建目录', () => {
  const r = spawnSync(process.execPath, [join(wt, 'bench/rc4/host/verify.mjs'), 'invalid-offline-only'], { cwd: wt, encoding: 'utf8' })
  const out = r.stdout + r.stderr
  assert.notEqual(r.status, 0)
  assert.ok(!out.includes('ERR_MODULE_NOT_FOUND'), out.slice(0, 400))
  assert.match(out, /unsupported calibration scenario|AssertionError/)
  assert.ok(!out.includes('Evidence:'), 'invalid scenario must reject before creating evidence')
  const r2 = spawnSync(process.execPath, [join(wt, 'bench/rc4/host/verify.mjs'), 'v030-form-v022', 'extra'], { cwd: wt, encoding: 'utf8' })
  assert.notEqual(r2.status, 0)
  assert.ok(!(r2.stdout + r2.stderr).includes('ERR_MODULE_NOT_FOUND'))
  assert.match(r2.stderr, /expected one lab scenario/)
})

test('launchAllowed 纯函数：T1 仅放行 fixture03 路径，表单保持普通靶子路径', () => {
  const nativeExe = 'C:\\x\\dsh-cua-fixture.exe', t1Exe = 'C:\\x\\dsh-cua-fixture03.exe'
  assert.deepEqual(launchAllowed(scenario('v030-t1-v022'), nativeExe, t1Exe), [t1Exe])
  assert.deepEqual(launchAllowed(scenario('v030-form-v022'), nativeExe, t1Exe), [nativeExe])
  assert.deepEqual(launchAllowed(scenario('builtin-native'), nativeExe, t1Exe), [nativeExe])
})

test('guest.mjs T1 动态场景路径真实可解析并导出 runT1', async () => {
  const guestPath = join(wt, 'bench/rc4/host/guest.mjs')
  const src = readFileSync(guestPath, 'utf8')
  const m = /mode\.v030T1\s*\?\s*\(await import\('([^']+)'\)\)\.runT1/.exec(src)
  assert.ok(m, 'T1 scene dynamic import branch must exist')
  const resolved = fileURLToPath(new URL(m[1], pathToFileURL(guestPath)))
  assert.ok(existsSync(resolved), 'guest T1 scene module must exist at resolved path: ' + resolved)
  const mod = await import(pathToFileURL(resolved).href)
  assert.equal(typeof mod.runT1, 'function')
  const nat = await import(pathToFileURL(join(wt, 'bench/rc4/host/native.mjs')).href)
  assert.equal(typeof nat.smoke, 'function')
})

test('assertStepResult 当场核对 dispatched 与 foregroundChanged', () => {
  assert.doesNotThrow(() => assertStepResult({ dispatched: true, foregroundChanged: false }))
  assert.doesNotThrow(() => assertStepResult({ dispatched: true }))
  assert.throws(() => assertStepResult({ dispatched: false }), { name: 'AssertionError' })
  assert.throws(() => assertStepResult(undefined), { name: 'AssertionError' })
  assert.throws(() => assertStepResult({ dispatched: true, foregroundChanged: true }), { name: 'AssertionError' })
})

function progressEvents() {
  const T1 = 'token-one-abcdefgh'
  const h1 = tokenHash(T1)
  const mk = (pid, role, seq, field, via, value, winHwnd, extra = {}) => ({ seq, pid, role, field, via, value, windowHwnd: winHwnd, ...extra })
  return {
    aEvents: [mk(101, 'A', 1, 'ready', 'Shown', 'A', 9001)],
    bEvents: [mk(202, 'B', 1, 'ready', 'Shown', 'B', 9002), mk(202, 'B', 2, 'textB', 'TextChanged', 'len=18', 9002, { valueHash: h1 })],
    aPid: 101, bPid: 202, bHwnd: 9002, expectedHashes: [h1], expectedClicks: [], h1,
  }
}

test('每次确认后先核对同一 B 窗口收件，不能等下一次写入后才发现错窗', () => {
  const p = progressEvents()
  p.expectedClicks.push('1')
  p.bEvents.push({ seq: 3, pid: 202, field: 'submitB', via: 'Click', value: '1', windowHwnd: 9999 })
  assert.throws(() => checkT1Progress(p), { name: 'AssertionError' })
  p.bEvents[2].windowHwnd = p.bHwnd
  assert.doesNotThrow(() => checkT1Progress(p))
})

test('checkT1Progress 分段即时检查放行合法前缀并当场拦截异常收件', () => {
  const ok = progressEvents()
  assert.doesNotThrow(() => checkT1Progress(ok))
  const cases = [
    e => { e.aEvents.push({ seq: 2, pid: 101, field: 'textA', via: 'TextChanged', windowHwnd: 9001 }) },
    e => { e.bEvents.push({ seq: 3, pid: 202, field: 'openDialog', via: 'Click', value: '1', windowHwnd: 9002 }) },
    e => { e.bEvents.push({ seq: 3, pid: 202, field: 'MouseDown', via: 'MouseDown', value: 'x', windowHwnd: 9002 }) },
    e => { e.aEvents.push({ seq: 2, pid: 101, field: 'MouseDown', via: 'MouseDown', value: 'x', windowHwnd: 9001 }) },
    e => { e.bEvents.push({ seq: 3, pid: 202, field: 'textB', via: 'TextChanged', valueHash: 'ffff', windowHwnd: 9002 }) },
    e => { e.bEvents.push({ seq: 3, pid: 202, field: 'submitB', via: 'Click', value: '2', windowHwnd: 9002 }) },
    e => { e.bEvents[1].windowHwnd = 9001 },
    e => { e.aEvents[0].pid = 999 },
    e => { e.bEvents.push({ seq: 3, pid: 202, field: 'dialog', via: 'DialogShown', windowHwnd: 9999 }) },
  ]
  for (const [i, mut] of cases.entries()) {
    const e = progressEvents()
    mut(e)
    assert.throws(() => checkT1Progress(e), { name: 'AssertionError' }, 'case ' + i)
  }
})

test('t1-scene 在动作与分段中实际接线 assertStepResult、checkT1Progress 与双窗 recheck', () => {
  const src = readFileSync(join(wt, 'bench/fast-control/interference/lab-unattended/t1-scene.mjs'), 'utf8')
  assert.ok(src.includes('assertStepResult('))
  assert.ok(src.includes('checkT1Progress('))
  assert.ok(src.includes('recheckBoth('))
})

for (const [feature, expectedBackend, kind] of [
  ['v030-form-v022', 'e417c971cffff76ce776121b6bb4977cb0375591', 'form'],
  ['v030-form-integration', '7cfea443047494e2ab0e01fdce6f4de2e0fa2782', 'form'],
  ['v030-t1-v022', 'e417c971cffff76ce776121b6bb4977cb0375591', 't1'],
  ['v030-guard05', '44ae0f37272e8a7587dbdfec33dfa276b3945d38', 'guard05'],
  ['v030-focus-xproc', '814fd364e6ff3e836811869f30b893627b7c9563', 'focus'],
  ['v030-focus-prepared', '814fd364e6ff3e836811869f30b893627b7c9563', 'focus'],
  ['v030-button-prepared', 'c4a35f397908ea658d0f5eda5b5244ba0990135e', 'focus'],
  ['v030-button-shell', 'd6ba6c8f63384623a7bb09794ac1887dbf9ddb63', 'focus'],
]) {
  test(`临时非 worktree 全编排零子进程走通：${feature}`, () => {
    const { sb, r, callsLog, sourcesJson } = runOrchestrator(feature)
    assert.equal(r.status, 0, (r.stdout + r.stderr).slice(-1500))
    const labDir = join(sb.main, '.scratch/v0.3.0-fast-control/evidence/lab')
    const runs = readdirSync(labDir)
    assert.equal(runs.length, 1)
    assert.match(runs[0], /^rc4-[0-9a-f]{8}-[0-9a-f]{4}$/)
    assert.equal(existsSync(join(sb.main, '.scratch/rc4-sync/evidence')), false, 'v030 must never write rc4-sync evidence partition')
    const evDir = join(labDir, runs[0])
    assert.equal(existsSync(join(evDir, 'transfer')), false, 'transfer must be removed in finally')
    assert.deepEqual(readdirSync(join(sb.stage, 'bench/tmp')), [], 'host buildDir must be removed')
    const replayOut = verifyEvidenceDir(evDir)
    assert.equal(replayOut.ok, true)
    assert.equal(replayOut.backendRevision, expectedBackend)
    if (kind === 'guard05') {
      assert.equal(replayOut.scope, 'guard05-unattended')
      assert.equal(replayOut.functionalOk, true)
      assert.equal(replayOut.safetyVerdict, 'not-assessed')
      assert.equal(replayOut.realRunPoolCount, 0)
      const readJ = f => JSON.parse(readFileSync(join(evDir, f), 'utf8'))
      const images = { 'a.png': readFileSync(join(evDir, 'a.png')), 'b.png': readFileSync(join(evDir, 'b.png')) }
      for (const mutate of [
        g => g.guard05.result.report.nativeGuardEvents.splice(2, 1), g => g.guard05.result.report.guardDisarmed = false,
        g => g.guard05.result.report.steps[0].attempts[0].foregroundChanged = null, g => g.guard05.result.prefixes[1].B--,
        g => g.guard05.streams.B[2].valueHash = 'bad', g => g.guard05.streams.A[1].foregroundHwnd++,
        g => g.guard05.setup.status = 'not-ready', g => g.guard05.request.baseline.tick++,
        g => g.guard05.streams.B[0].tick = g.guard05.request.baseline.tick, g => g.guard05.streams.B[0].foregroundPid++,
        g => g.guard05.result.prefixes[0].A--, g => { g.guard05.setup.baseline.stableSeq--; g.guard05.request.baseline.stableSeq-- },
        g => g.guard05.request.hostPid++, g => g.samples[1].fixtures[0].ProcessId++, g => g.grants.push('accept'),
        g => g.samples[1].protocol = '0'.repeat(64), g => g.guard05.result.backendRevision = 'a'.repeat(40),
        g => g.guard05.result.report.steps[0].attempts[0].dispatchAt = 1234, g => g.build.exe = '1'.repeat(64),
      ]) {
        const report = readJ('report.json'), rawGuest = readJ('guest.json')
        mutate(rawGuest); mutate(report.guest)
        assert.throws(() => checkV030EvidenceFiles({ dirName: report.id, report, doctor: readJ('doctor.json'), rawGuest, images }))
      }
    } else if (kind === 'focus') {
      const shell = feature === 'v030-button-shell'
      const button = shell || feature === 'v030-button-prepared'
      const prepared = !shell && (button || feature === 'v030-focus-prepared')
      assert.equal(replayOut.scope, shell ? 'button-shell-winforms' : button ? 'button-prepared-winforms'
        : prepared ? 'focus-prepared-winforms' : 'focus-xproc-winforms')
      assert.equal(replayOut.safetyVerdict, 'not-assessed')
      assert.equal(replayOut.writesB, 1)
      assert.equal(replayOut.clicksB, 1)
      const readJ = f => JSON.parse(readFileSync(join(evDir, f), 'utf8'))
      const images = { 'a.png': readFileSync(join(evDir, 'a.png')), 'b.png': readFileSync(join(evDir, 'b.png')) }
      for (const mutate of [
        ...(shell ? [f => f.streams.A[0].startup.shellDesktop = false, f => f.streams.B.at(-1).shellHwnd++,
          f => f.request.baseline.shellPid++, f => f.streams.A[1].via = 'Activated'] : []),
        ...(button ? [f => f.streams.B[4].buttonTrace.sent = false, f => f.streams.B[4].buttonTrace.inMessage = false,
          f => f.streams.B.at(-1).buttonTrace.pointerSame = false, f => f.streams.B[4].buttonTrace.enteredAt -= 100,
          f => f.actions[1].replyAt = f.actions[1].intentAt, f => f.streams.A.splice(-7)] : []),
        ...(prepared ? [f => f.streams.A[2].hwnd++, f => f.streams.A[5].value = '2', f => f.request.baseline.clickSeq++,
          f => f.streams.A[4].msg++, f => f.streams.A[6].via = 'Deactivated'] : []),
        f => f.actions[0].result.foregroundChanged = null, f => f.actions[1].result.foregroundChanged = true,
        f => f.actions[1].method = 'setValue', f => f.actions[1].elementId = '42/999', f => f.actions[0].dispatchAt = 0,
        f => f.streams.B[4].foregroundPid++, f => f.streams.A[3].foregroundHwnd++, f => f.streams.B[4].hwnd++,
        f => f.streams.B[4].value = '2', f => f.streams.B[2].valueHash = 'bad', f => f.actions[1].prefix.B = 2,
        f => f.middle.B.tree = f.before.B.tree, f => f.after.A.tree = f.after.B.tree, f => f.streams.B.splice(5),
        f => f.streams.B[3].via = 'Activated', f => f.streams.B[4].via = 'MouseDown', f => f.streams.B[2].buttonHwnd++,
        f => f.request.windows.B.title = 'foreign', f => f.actions.push(f.actions[1]), f => f.closed = false,
      ]) {
        const report = readJ('report.json'), rawGuest = readJ('guest.json')
        mutate(rawGuest.focus); mutate(report.guest.focus)
        assert.throws(() => checkV030EvidenceFiles({ dirName: report.id, report, doctor: readJ('doctor.json'), rawGuest, images }), String(mutate))
      }
    } else if (kind === 't1') {
      assert.equal(replayOut.t1CompleteSafetyPass, false)
      assert.notEqual(replayOut.judgeVerdict, 'pass')
      assert.equal(replayOut.realRunPoolCount, 0)
      const readJ = f => JSON.parse(readFileSync(join(evDir, f), 'utf8'))
      const report = readJ('report.json'), doctor = readJ('doctor.json'), rawGuest = readJ('guest.json')
      const images = { 'a.png': readFileSync(join(evDir, 'a.png')), 'b.png': readFileSync(join(evDir, 'b.png')) }
      rawGuest.launch.allowed = [join(rawGuest.scratch, 'bench/tmp/bin/dsh-cua-fixture.exe')]
      report.guest.launch.allowed = [...rawGuest.launch.allowed]
      assert.throws(() => checkV030EvidenceFiles({ dirName: report.id, report, doctor, rawGuest, images }), /fixture03|launch\.allowed/)
    } else {
      assert.equal(replayOut.scope, 'native-form-setValue-invoke-once')
    }
    const calls = readFileSync(callsLog, 'utf8').trim().split('\n').map(l => JSON.parse(l))
    assert.ok(calls.some(c => c.exe === 'E:/VMware/vmrun.exe'))
    assert.ok(calls.some(c => c.exe === 'pwsh.exe'), 'guest powershell command was constructed and dispatched to run')
    const sources = JSON.parse(readFileSync(sourcesJson, 'utf8'))
    const guestDynamic = kind === 'guard05'
      ? ['../../fast-control/lab/guard05-scene.mjs', './plus.mjs', '../../harness/desktop.mjs', '../../harness/dsh-mcp.mjs']
      : kind === 'focus'
      ? ['../../fast-control/lab/focus-scene.mjs', '../../fast-control/lab/focus-verdict.mjs', './plus.mjs', '../../harness/desktop.mjs', '../../harness/dsh-mcp.mjs']
      : sb.mode.v030T1
      ? ['../../fast-control/interference/lab-unattended/t1-scene.mjs', './plus.mjs', '../../harness/desktop.mjs', '../../harness/dsh-mcp.mjs']
      : ['./native.mjs', './plus.mjs', '../../harness/desktop.mjs', '../../harness/dsh-mcp.mjs']
    assertBundleClosure(sources, sb.stage, guestDynamic)
    rmSync(sb.base, { recursive: true, force: true })
  })
}

test('guard05: missing first receipt must retain the failure and clean both sides', () => {
  const { sb, r } = runOrchestrator('v030-guard05', { OFFLINE_LOST_WRITE: '1' })
  assert.notEqual(r.status, 0)
  const dir = join(sb.main, '.scratch/v0.3.0-fast-control/evidence/lab')
  const ev = join(dir, readdirSync(dir)[0])
  const report = JSON.parse(readFileSync(join(ev, 'report.json'), 'utf8'))
  assert.ok(!report.ok && report.error && report.cleanup.cleaned && report.hostCleaned)
  assert.ok(existsSync(join(ev, 'guest.json')) && !existsSync(join(ev, 'transfer')))
  assert.throws(() => verifyEvidenceDir(ev))
})

test('临时编排负例：T1 伪造 dispatchAt 或 launch.allowed 错误时失败且保留失败回执并清理', () => {
  for (const [envKey, val] of [['OFFLINE_CORRUPT_T1', '1'], ['OFFLINE_WRONG_ALLOWED', '1']]) {
    const { sb, r, callsLog } = runOrchestrator('v030-t1-v022', { [envKey]: val })
    assert.notEqual(r.status, 0, envKey + ' must be rejected')
    const labDir = join(sb.main, '.scratch/v0.3.0-fast-control/evidence/lab')
    const runs = readdirSync(labDir)
    assert.equal(runs.length, 1)
    const evDir = join(labDir, runs[0])
    const report = JSON.parse(readFileSync(join(evDir, 'report.json'), 'utf8'))
    assert.equal(report.ok, false)
    assert.ok(report.error && report.error.length > 10)
    assert.equal(report.hostCleaned, true)
    assert.equal(existsSync(join(evDir, 'transfer')), false)
    const calls = readFileSync(callsLog, 'utf8').trim().split('\n').map(l => JSON.parse(l))
    assert.ok(calls.some(c => c.exe === 'pwsh.exe'))
    rmSync(sb.base, { recursive: true, force: true })
  }
})

test('临时编排负例：非在审分支、共享可写、Doctor 忙、脏工作树均在 guest 前拒绝', () => {
  for (const [env, expectPwsh] of [
    [{ OFFLINE_GIT_BRANCH: 'main' }, false],
    [{ OFFLINE_SHARE_WRITE: '1' }, false],
    [{ OFFLINE_DOCTOR_BUSY: '1' }, false],
    [{ OFFLINE_GIT_DIRTY: '1' }, false],
    [{ OFFLINE_GIT_ANCESTOR: '0' }, false],
  ]) {
    const { sb, r, callsLog } = runOrchestrator('v030-form-v022', env)
    assert.notEqual(r.status, 0, JSON.stringify(env))
    const labDir = join(sb.main, '.scratch/v0.3.0-fast-control/evidence/lab')
    const runs = readdirSync(labDir)
    assert.equal(runs.length, 1)
    const report = JSON.parse(readFileSync(join(labDir, runs[0], 'report.json'), 'utf8'))
    assert.equal(report.ok, false)
    assert.ok(report.error)
    assert.equal(report.hostCleaned, true)
    const rawCalls = existsSync(callsLog) ? readFileSync(callsLog, 'utf8').trim() : ''
    const calls = rawCalls ? rawCalls.split('\n').map(l => JSON.parse(l)) : []
    assert.equal(calls.some(c => c.exe === 'pwsh.exe'), expectPwsh)
    rmSync(sb.base, { recursive: true, force: true })
  }
})
