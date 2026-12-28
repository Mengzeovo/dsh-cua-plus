import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import { exportPlusInputs } from '../../rc4/host/plus.mjs'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

function assertGuardSinkWiring(src) {
  assert.ok(src.includes('desktop.GuardInputSink = guardsField is { HasActiveLeases: true } ? OnGuardRawInput : null'), 'GuardInputSink 必须绑定包装方法而非直接暴露 OnExternalInput')
  const wIdx = src.indexOf('private void OnGuardRawInput')
  assert.ok(wIdx > 0 && src.slice(wIdx, wIdx + 400).includes('finally') && src.slice(wIdx, wIdx + 400).includes('SyncGuardInputSink()'), 'OnGuardRawInput 必须在 finally 中同步清空已失效输入汇')
  assert.ok(src.includes('guard.EnterProtectedPerform('), '测试分支必须调用同一锁内最后核验+占用的 EnterProtectedPerform')
  const entry = readRel(nativeRel + '/entry/DesktopExecutor.cs')
  const capture = entry.indexOf('context.GuardId = guard.CaptureRequestGuard(')
  assert.ok(capture > 0 && capture < entry.indexOf('return await ExecuteWithInputGapAsync('), '请求必须在首次排队前绑定租约，不能等到 Perform')
  assert.ok(!src.includes('CaptureRequestGuard(') && src.includes('InputClock(), context.GuardId)'), '执行器不能在等待后重新认领新任务的租约')
  assert.ok(/catch\s*\{[^}]*SyncGuardInputSink\(\);[^}]*throw;/.test(src), 'EnterProtectedPerform/BeforePerform 抛错路径必须同步输入汇后重抛')
  assert.ok(!src.includes('guard.BeforePerform('), '测试分支不得再走分离的 BeforePerform+EnterPerform 间隙路径')
  const enterIdx = src.indexOf('guard.EnterProtectedPerform(')
  const tail = src.slice(Math.max(0, enterIdx - 300), enterIdx + 1200)
  assert.ok(tail.includes('finally') && tail.includes('guard.ExitPerform(handle)') && tail.includes('SyncGuardInputSink()'), '占用句柄必须在 finally 中释放并同步输入汇')
}

const worktree = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const nativeRel = 'upstream/computer-use/cua-windows/native'
const readRel = rel => fs.readFileSync(path.join(worktree, rel), 'utf8')

function containsToken(buf, token) {
  return buf.includes(Buffer.from(token, 'utf8')) || buf.includes(Buffer.from(token, 'utf16le'))
}

const FORBIDDEN_TOKENS = ['armBatchGuard', 'getBatchGuardStatus', 'disarmBatchGuard', 'cancelBatchGuard', 'BatchGuard', 'GuardInputSink']

function assertNoGuardSurface(binary) {
  for (const token of FORBIDDEN_TOKENS) {
    assert.equal(containsToken(binary, token), false, '生产二进制不应包含守卫端点/类型字符串: ' + token)
  }
  // 对照组：正常 CUA 方法字符串必须存在，防止二进制损坏或检查空转。
  assert.ok(containsToken(binary, 'pressKey') && containsToken(binary, 'getState'), '生产二进制缺少常规 CUA 方法名，对照检查失败')
}

test('原生无快速能力对照构建：csproj 与构建脚本不定义 CUA_BATCH_GUARD_HARNESS，且无请求/配置/环境变量运行时开关', () => {
  const prodCsproj = readRel(nativeRel + '/entry/CuaWindows.csproj')
  assert.equal(/DefineConstants/i.test(prodCsproj), false, '生产 csproj 不得设置 DefineConstants')
  const buildScript = readRel('scripts/build.mjs')
  assert.equal(/CUA_BATCH_GUARD_HARNESS|DefineConstants/.test(buildScript), false, 'build.mjs 不得传守卫编译常量')
  const testCsproj = readRel(nativeRel + '/tests/Protocol.Tests.csproj')
  assert.ok(testCsproj.includes('CUA_BATCH_GUARD_HARNESS'), '测试工程须显式定义测试常量以保留真实 BatchGuard 测试')

  for (const rel of ['BatchGuard.cs', 'DesktopExecutor.BatchGuard.cs']) {
    const txt = readRel(nativeRel + '/entry/' + rel)
    assert.ok(txt.includes('#if CUA_BATCH_GUARD_HARNESS') && txt.trimEnd().endsWith('#endif // CUA_BATCH_GUARD_HARNESS'), rel + ' 整体须受构建常量保护')
  }
  for (const rel of ['DesktopExecutor.cs', 'DesktopExecutor.BatchGuard.cs', 'BatchGuard.cs', 'DesktopActivity.cs', 'WindowInputMonitor.cs']) {
    assert.equal(readRel(nativeRel + '/entry/' + rel).includes('GetEnvironmentVariable'), false, rel + ' 不得有环境变量旁路')
  }
  const de = readRel(nativeRel + '/entry/DesktopExecutor.cs')
  const execIdx = de.indexOf('if (request.Method == "armBatchGuard")')
  const beforeExec = de.slice(0, execIdx)
  assert.ok(beforeExec.slice(-80).includes('#if CUA_BATCH_GUARD_HARNESS'), 'Execute 控制分派须紧贴 #if 块内')
  assert.ok(de.includes('operation => operation.Perform()'), '生产 Perform 回调须保留原直达路径')
  assert.ok(de.includes('clients[state.Connection]'), 'harness 分支保留连接表供审阅')
  // clients 连接表读写只能出现在 #if CUA_BATCH_GUARD_HARNESS 块内
  const noHarness = withoutHarnessBranches(de)
  assert.equal(noHarness.includes('clients['), false, '非 harness 编译路径不得读写 clients 连接表')
  assert.equal(noHarness.includes('clients.'), false, '非 harness 编译路径不得调用 clients 字典方法')
  assert.equal(noHarness.includes('SyncGuardInputSink'), false, '非 harness 编译路径不得引用守卫汇')
})

function buildNative(root, ...extra) {
  const localRoot = path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'dotnet')
  const dotnetRoot = process.env.DOTNET_ROOT || localRoot
  const localDotnet = path.join(dotnetRoot, 'dotnet.exe')
  const dotnet = fs.existsSync(localDotnet) ? localDotnet : 'dotnet'
  const csproj = path.join(root, nativeRel, 'entry/CuaWindows.csproj')
  const b = spawnSync(dotnet, [
    'build', csproj, '--source', 'C:\\offline-nonexistent-feed', '--ignore-failed-sources',
    '-p:NuGetAudit=false', '-p:EnableWindowsTargeting=true', '--nologo', '-v:q', ...extra,
  ], { cwd: root, encoding: 'utf8', timeout: 90_000, windowsHide: true, env: { ...process.env, DOTNET_ROOT: dotnetRoot, DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1' } })
  assert.equal(b.status, 0, 'CuaWindows.csproj 离线构建失败:\n' + (b.stdout || '') + '\n' + (b.stderr || ''))
}

// Compile the Windows dispatch path, not just the portable probe. Never launch it here.
test('隔离归档实际构建 net48 守卫助手，包含窗口授权与写前检查', { timeout: 120_000 }, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't05-win-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: worktree, encoding: 'utf8', windowsHide: true }).trim()
  const { cwd } = exportPlusInputs(worktree, dir, 'clean-head', head)
  const output = path.join(dir, 'guarded')
  buildNative(cwd, '-c', 'Release', '-o', output, '-p:DefineConstants=CUA_BATCH_GUARD_HARNESS', '-p:RestoreLockedMode=true')
  const exe = fs.readFileSync(path.join(output, 'dsh-cua-windows.exe'))
  for (const token of ['armBatchGuard', 'getBatchGuardStatus', 'cancelBatchGuard', 'disarmBatchGuard', 'CaptureRequestGuard', 'CheckDispatch']) {
    assert.ok(containsToken(exe, token), '真实助手缺少守卫入口: ' + token)
  }
})

test('原生无快速能力对照二进制：离线构建 CuaWindows.csproj 后产物不含守卫端点/类型元数据字符串且检测器自证有效', { timeout: 120_000 }, () => {
  buildNative(worktree)

  const binRoot = path.join(worktree, nativeRel, '.build/CuaWindows/bin')
  const artifacts = []
  const walk = dir => {
    if (!fs.existsSync(dir)) return
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else if (e.name === 'dsh-cua-windows.exe' || e.name === 'dsh-cua-windows.dll') artifacts.push(p)
    }
  }
  walk(binRoot)
  assert.ok(artifacts.length > 0, '未找到生产 dsh-cua-windows 构建产物')
  for (const file of artifacts) {
    const buf = fs.readFileSync(file)
    assertNoGuardSurface(buf)
    assertNoGuardSurface(fs.readFileSync(path.join(path.dirname(file), 'CuaProtocol.dll')))
    // 检测器自证：注入端点字符串后必须被识别为违规（非恒真测试）
    assert.throws(() => assertNoGuardSurface(Buffer.concat([buf, Buffer.from('armBatchGuard', 'utf8')])), /不应包含守卫/)
  }
})

function withoutHarnessBranches(src) {
  // Compare the opt-out build, preserving unrelated directives verbatim.
  const out = [], stack = []
  for (const line of src.replace(/\r\n/g, '\n').split('\n')) {
    const t = line.trim()
    if (/^#if CUA_/.test(t)) {
      assert.match(t, /^#if CUA_(?:BATCH_GUARD_HARNESS|FAST_FORM_GUARD)(?: \|\| CUA_FAST_FORM_GUARD)?$/)
      stack.push(false)
    } else if (stack.length && t === '#elif CUA_BATCH_GUARD_HARNESS') stack[stack.length - 1] = false
    else if (stack.length && t === '#else') stack[stack.length - 1] = true
    else if (stack.length && t.startsWith('#endif')) stack.pop()
    else if (stack.every(Boolean)) out.push(line)
  }
  assert.equal(stack.length, 0)
  return out.join('\n')
}

test('生产 TS 入口包含快速表单且排除试验批次：无 fastGuardEnabled 伪配置、无 cuaFastGuard 服务、静态与打包双证及自证反例', () => {
  const src = readRel('upstream/computer-use/cua-windows/src/index.ts')
  for (const token of ['fastGuardEnabled', 'cuaFastGuard', 'fast-control/guard', 'installFastControlGuard', 'runTwoStep', 'productionFastGuardInstallOptions']) {
    assert.equal(src.includes(token), false, '生产 src/index.ts 不得引用守卫/伪配置/服务标记: ' + token)
  }
  const r = spawnSync(process.execPath, [path.join(worktree, 'bench/fast-control/guard/verify-ts-build.mjs')], { cwd: worktree, encoding: 'utf8', timeout: 60_000, windowsHide: true })
  assert.equal(r.status, 0, 'verify-ts-build 失败: ' + r.stdout + '\n' + r.stderr)
  const line = (r.stdout || '').trim().split(/\r?\n/).filter(Boolean).pop()
  const summary = JSON.parse(line)
  assert.equal(summary.guardBundled, false)
  assert.equal(summary.formLinked, true)
  assert.equal(summary.productionGuardExcluded, true, JSON.stringify(summary))
  assert.equal(summary.detectorSelfTestOk, true)
  assert.equal(summary.harnessBuildOk, true); assert.equal(summary.harnessHasGuardEntry, true)
})

test('测试分支 DesktopExecutor.BatchGuard 接线：输入汇经同步包装并在最后租约锁存/拒绝时清空，原子进入与退出配对', () => {
  const src = readRel('upstream/computer-use/cua-windows/native/entry/DesktopExecutor.BatchGuard.cs')
  assertGuardSinkWiring(src)
  assert.throws(() => assertGuardSinkWiring(src.replace('desktop.GuardInputSink = guardsField is { HasActiveLeases: true } ? OnGuardRawInput : null', 'desktop.GuardInputSink = guardsField is { HasActiveLeases: true } active ? active.OnExternalInput : null')), '自证：把包装换回裸 OnExternalInput 必须被抓')
  assert.throws(() => assertGuardSinkWiring(src.replace('guard.EnterProtectedPerform(', 'guard.BeforePerform(')), '自证：退回分离 BeforePerform 路径必须被抓')
})

test('无快速能力分支：保留单步 WinForms 和 invoke 的旧版对照，锁定 0.4 同步后的精确增量', () => {
  const sync = '4f1c380725ac5a43b6596130ee8f21198802dcd7'
  const changed = new Set(['DesktopExecutor.cs', 'WindowInputMonitor.cs', 'Dispatchers.cs'])
  const snapshot = (revision, rel) => execFileSync('git', ['show', revision + ':' + rel],
    { cwd: worktree, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).replace(/\r\n/g, '\n')
  for (const f of ['DesktopExecutor.cs', 'DesktopActivity.cs', 'WindowInputMonitor.cs', 'InputFocus.cs', 'RecipientWatch.cs', 'Dispatchers.cs']) {
    const rel = nativeRel + '/entry/' + f
    const prodSrc = withoutHarnessBranches(fs.readFileSync(path.join(worktree, rel), 'utf8'))
    const baseSrc = snapshot('c93a15f', rel)
    let expected = baseSrc
    if (f === 'Dispatchers.cs') {
      const anchor = '    private WindowDispatch? dispatch;'
      expected = baseSrc.replace(anchor, '    internal WinFormsBinding? BackgroundControl { get; set; }\n' + anchor)
      const timer = '        using var timer = new Timer(_ =>'
      expected = expected.replace(timer, '        var timeout = BackgroundControl?.AxTimeout(this) ?? Config.AxTimeoutMs;\n' + timer)
        .replace('null, Config.AxTimeoutMs, Timeout.Infinite', 'null, timeout, Timeout.Infinite')
    }
    if (f === 'DesktopExecutor.cs') {
      const dispatch = '                    await mta.Invoke(() => { act(); return true; }, cancellation);'
      const original = [dispatch, '                    record(target);', '                    return new { dispatched = true };'].join('\n')
      assert.equal(baseSrc.split(original).length, 2, 'expected exactly one legacy invoke success reply')
      expected = baseSrc.replace(original, dispatch + '\n                    return completed(target, foreground, true);')
      const admit = '        return await ExecuteWithInputGapAsync(request, state, context, config.InputGap.For(request.Method, request.Params), cancellation);'
      expected = expected.replace(admit, ['        try { return await ExecuteWithInputGapAsync(request, state, context, config.InputGap.For(request.Method, request.Params), cancellation); }', '        finally { context.BackgroundControl?.Watch.Dispose(); }'].join('\n'))
      // Permit only these two single-action branches. All original UIA fallbacks stay pinned.
      const button = '                if (await TryWinForms(app, target, element, pin, parameters, foreground, context, completed, null) is { } guarded) return guarded;'
      const edit = '                if (await TryWinForms(app, target, element, pin, parameters, foreground, context, completed, act) is { } guarded) return guarded;'
      const invoke = ['                return new(async () =>', '                {', dispatch].join('\n')
      const setValue = ['                return new(async () => { await mta.Invoke(() => { act(); return true; }, cancellation); return completed(target, foreground, true); },', '                    ElementSite(app, element, new PointerGesture.Move()), pin.Dispose);'].join('\n')
      for (const [anchor, line] of [[invoke, button], [setValue, edit]]) {
        assert.equal(expected.split(anchor).length, 2, 'expected one unambiguous UIA path')
        expected = expected.replace(anchor, line + '\n' + anchor)
      }
    }
    // Only the simulator, window selection and GA_ROOT integration changed these opt-out files.
    // Check the original whitelist on the first parent, then pin the reviewed merge, never HEAD.
    if (changed.has(f)) {
      assert.equal(withoutHarnessBranches(snapshot(sync + '^1', rel)), expected, f + ' 同步前的单步对照不符')
      expected = withoutHarnessBranches(snapshot(sync, rel))
    }
    assert.equal(prodSrc, expected, f + ' 出现未审查的无快速能力分支变化')
  }
})
