import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { offlineVersions } from '../forms-host/offline-version.mjs'

const benchDir = path.dirname(fileURLToPath(import.meta.url))
const worktree = path.resolve(benchDir, '..', '..', '..')
const electronExe = process.env.DSH_ELECTRON_EXECUTABLE || process.env.DSH_NODE_EXECUTABLE
const dshInstall = process.env.DSH_INSTALL_DIR

function runProcess(exe, args, env = {}, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, { cwd: worktree, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    let stdout = '', stderr = ''
    child.stdout.on('data', (d) => { stdout += d.toString('utf8') })
    child.stderr.on('data', (d) => { stderr += d.toString('utf8') })
    const timer = setTimeout(() => { child.kill(); reject(new Error('子进程超时:\n' + stdout + '\n' + stderr)) }, timeoutMs)
    child.on('error', (err) => { clearTimeout(timer); reject(err) })
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }) })
  })
}

test('隔离真实 DSH Host：实际挂载插件与 LlmRuntime、宿主策略、无网测试模型全链路验收', async (t) => {
  if (!electronExe || !dshInstall) return t.skip('缺少 DSH_NODE_EXECUTABLE 或 DSH_INSTALL_DIR 锚点，拒绝用无关 node 代替')
  if (!fs.existsSync(electronExe)) return t.skip('DSH_NODE_EXECUTABLE 路径不存在：' + electronExe)
  const res = await runProcess(electronExe, ['--expose-internals', path.join(benchDir, 'isolated-host-worker.mjs')], {
    ELECTRON_RUN_AS_NODE: '1',
    T02_DSH_INSTALL_DIR: dshInstall,
    T02_PLUGIN_URL: pathToFileURL(path.join(worktree, 'fast-control', 'model-route', 'plugin.mjs')).href,
  })
  assert.equal(res.code, 0, '隔离宿主工作进程失败:\n' + res.stdout + '\n' + res.stderr)
  const line = res.stdout.split(/\r?\n/).find((l) => l.startsWith('T02_EVIDENCE='))
  assert.ok(line, '缺少证据输出:\n' + res.stdout + '\n' + res.stderr)
  const ev = JSON.parse(line.slice('T02_EVIDENCE='.length))
  assert.equal(ev.ok, true)
  assert.ok(offlineVersions.includes(ev.dshVersion))
  assert.equal(ev.electronProcessType, undefined, '必须是 ELECTRON_RUN_AS_NODE 纯 Node 模式，不得启动 GUI')
  assert.equal(ev.desktopServicesPresent, false)
  assert.equal(ev.mainRoutePromptDispatches, 0)
  assert.equal(ev.mainAdapterPrepareCalls, 0)
  assert.equal(ev.dedicatedRequestsObserved, true)
  assert.ok(Number.isInteger(ev.dedicatedRequests) && ev.dedicatedRequests > 0)
  assert.equal(ev.realModelTested, false)
  assert.equal(ev.offlineAdapterOnly, true)
  assert.ok(ev.checksPassed >= 40, '断言覆盖点偏少：' + ev.checksPassed)
})

test('最小无权限试用入口：普通 node 直接离线运行并输出中文摘要与脱敏证据，支持 --host 真实宿主模式', async (t) => {
  const local = await runProcess(process.execPath, [path.join(benchDir, 'trial.mjs')], {}, 15000)
  assert.equal(local.code, 0, local.stderr)
  assert.match(local.stdout, /受限模型路线无权限试用/)
  assert.match(local.stdout, /真实获准模型已验证：否/)
  assert.ok(!local.stdout.includes('sk-trial-secret-999888777'))

  if (!electronExe || !dshInstall || !fs.existsSync(electronExe)) return t.skip('缺少有效 DSH_NODE_EXECUTABLE 或 DSH_INSTALL_DIR 锚点，跳过 --host 试用测试')
  const hosted = await runProcess(process.execPath, [path.join(benchDir, 'trial.mjs'), '--host'], {
    DSH_NODE_EXECUTABLE: electronExe, DSH_INSTALL_DIR: dshInstall,
  }, 30000)
  assert.equal(hosted.code, 0, hosted.stderr + '\n' + hosted.stdout)
  assert.ok(offlineVersions.some(version => hosted.stdout.includes(version)))
  assert.match(hosted.stdout, /隔离宿主运行：通过/)
})
