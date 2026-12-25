import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const worktree = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')

// 注意：DSH_NODE_EXECUTABLE（Electron 二进制）是 GUI 子系统程序，pwsh 用 & 调 stdout 会丢；
// 这里必须用 Node child_process.spawn + stdio pipe + ELECTRON_RUN_AS_NODE=1 捕获真实输出。
test('05 批内接管保护：真实 DSH PTC/CUA 宿主 + 真实 NativeClient + C# BatchGuard 组件集成', { timeout: 240_000 }, t => runHost(t, false))
test('05 专用 cua_run_code 注册器：受保护填写及两种接管时序', { timeout: 240_000 }, t => runHost(t, true))
test('05 候选入口：独立收件校验失败后第二步不到原生，撤租约且拒绝重放', { timeout: 240_000 }, t => runHost(t, true, true))

async function runHost(t, dedicated, lostReceipt = false) {
  const electron = process.env.DSH_NODE_EXECUTABLE || process.env.DSH_ELECTRON_EXECUTABLE
  const dshInstall = process.env.DSH_INSTALL_DIR
  if (!electron || !dshInstall) return t.skip('缺少 DSH_NODE_EXECUTABLE 或 DSH_INSTALL_DIR 环境锚点：拒绝默认启动 DSH/Electron 或任何真实设备')
  if (!fs.existsSync(electron)) return t.skip('DSH_NODE_EXECUTABLE 不存在：' + electron)
  // 干净检出前置：先离线构建测试探针 Protocol.Tests.csproj（不引入日常配置，不联网，失败给出清晰构建输出）。
  const localDotnetRoot = path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'dotnet')
  const dotnetRoot = process.env.DOTNET_ROOT || (fs.existsSync(path.join(localDotnetRoot, 'dotnet.exe')) ? localDotnetRoot : '')
  const dotnet = dotnetRoot ? path.join(dotnetRoot, 'dotnet.exe') : 'dotnet'
  const testCsproj = path.join(worktree, 'upstream/computer-use/cua-windows/native/tests/Protocol.Tests.csproj')
  const build = spawnSync(dotnet, [
    'build', testCsproj, '--source', 'C:\\offline-nonexistent-feed', '--ignore-failed-sources',
    '-c', 'Guard05', '-p:DefineConstants=CUA_BATCH_GUARD_HARNESS', '-p:RestoreLockedMode=true',
    '-p:NuGetAudit=false', '--nologo', '-v:q',
  ], {
    cwd: worktree, encoding: 'utf8', timeout: 120_000, windowsHide: true,
    env: { ...process.env, ...(dotnetRoot ? { DOTNET_ROOT: dotnetRoot } : {}), DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1' },
  })
  assert.equal(build.status, 0, '离线自动构建测试探针 Protocol.Tests.csproj 失败（可用 README 构建命令先构建）:\n' + (build.stdout || '').slice(-2000) + '\n' + (build.stderr || '').slice(-2000))

  const protocolTests = path.join(worktree, 'upstream/computer-use/cua-windows/native/.build/Protocol.Tests/bin/Guard05/net10.0-windows10.0.19041/Protocol.Tests.dll')
  const admission = spawnSync(dotnet, [protocolTests, '--guard05-admission'], {
    cwd: worktree, encoding: 'utf8', timeout: 30000, windowsHide: true,
  })
  assert.equal(admission.status, 0, 'candidate protocol admission failed: ' + admission.stderr)
  assert.match(admission.stdout, /Guard05 candidate admission: [1-9]\d* checks passed/)

  const outFile = path.join(os.tmpdir(), 't05-host-integration-' + process.pid + '-' + Date.now() + '.json')
  const args = ['--expose-internals', path.join(worktree, 'bench/fast-control/guard/host-worker.mjs')]
  if (dedicated) args.push('--cua-program')
  if (lostReceipt) args.push('--missing-receipt')
  const child = spawn(electron, args, {
    cwd: worktree, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, ...(dotnetRoot ? { DOTNET_ROOT: dotnetRoot } : {}), ELECTRON_RUN_AS_NODE: '1', DSH_INSTALL_DIR: dshInstall, T05_WORKTREE: worktree, T05_OUT_FILE: outFile },
  })
  let stdoutTail = '', stderrTail = ''
  child.stdout.on('data', d => { stdoutTail = (stdoutTail + String(d)).slice(-2000) })
  child.stderr.on('data', d => { stderrTail = (stderrTail + String(d)).slice(-4000) })
  let timedOut = false
  const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, 210_000)
  const code = await new Promise(resolve => { child.on('error', () => resolve(-1)); child.on('close', c => resolve(c)) })
  clearTimeout(timer)
  let payload = null
  try { if (fs.existsSync(outFile)) payload = JSON.parse(fs.readFileSync(outFile, 'utf8')) } finally { fs.rmSync(outFile, { force: true }) }

  assert.ok(payload, `worker 未产出结果文件 timedOut=${timedOut} exit=${code}\nstdoutTail=${stdoutTail}\nstderrTail=${stderrTail}`)
  if (payload.fatal) assert.fail('worker 致命异常: ' + payload.fatal)
  assert.equal(payload.provenance?.realDesktopTested, false)
  assert.equal(payload.provenance?.realModelTested, false)
  assert.equal(payload.provenance?.realHumanInterventionTested, false)
  if (lostReceipt) assert.deepEqual(payload.results.map(r => r.id), ['S15-isolated-request'])
  else if (dedicated) assert.deepEqual(payload.results.map(r => r.id), ['S1-normal-two-step', 'S2-touch-between-steps', 'S3-intent-touch-dispatch-B', 'S15-isolated-request'])

  for (const r of payload.results) {
    await t.test(r.id + ' ' + r.name, () => {
      assert.equal(r.pass, true, r.pass ? '' : JSON.stringify(r.failures))
    })
  }
  t.diagnostic('真实宿主集成场景通过 ' + payload.passCount + '/' + payload.totalCount + '；证据性质 offline-real-component（非真机桌面、非真实模型、非真实人类介入）')
  assert.equal(code, 0, 'worker 退出码非 0: ' + code + ' stderr=' + stderrTail.slice(-800))
  assert.equal(payload.passCount, payload.totalCount)
}
