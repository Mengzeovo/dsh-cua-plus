import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const worktree = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')

// 注意：DSH_NODE_EXECUTABLE（Electron 二进制）是 GUI 子系统程序，pwsh 用 & 调 stdout 会丢；
// 这里必须用 Node child_process.spawn + stdio pipe + ELECTRON_RUN_AS_NODE=1 捕获真实输出。
test('05 批内接管保护：真实 DSH PTC/CUA 宿主 + 真实 NativeClient + C# BatchGuard 组件集成', { timeout: 240_000 }, async t => {
  const electron = process.env.DSH_NODE_EXECUTABLE || process.env.DSH_ELECTRON_EXECUTABLE
  const dshInstall = process.env.DSH_INSTALL_DIR
  if (!electron || !dshInstall) return t.skip('缺少 DSH_NODE_EXECUTABLE 或 DSH_INSTALL_DIR 环境锚点：拒绝默认启动 DSH/Electron 或任何真实设备')
  if (!fs.existsSync(electron)) return t.skip('DSH_NODE_EXECUTABLE 不存在：' + electron)
  const outFile = path.join(os.tmpdir(), 't05-host-integration-' + process.pid + '-' + Date.now() + '.json')
  const child = spawn(electron, ['--expose-internals', path.join(worktree, 'bench/fast-control/guard/host-worker.mjs')], {
    cwd: worktree, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', DSH_INSTALL_DIR: dshInstall, T05_WORKTREE: worktree, T05_OUT_FILE: outFile },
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

  for (const r of payload.results) {
    await t.test(r.id + ' ' + r.name, () => {
      assert.equal(r.pass, true, r.pass ? '' : JSON.stringify(r.failures))
    })
  }
  t.diagnostic('真实宿主集成场景通过 ' + payload.passCount + '/' + payload.totalCount + '；证据性质 offline-real-component（非真机桌面、非真实模型、非真实人类介入）')
  assert.equal(code, 0, 'worker 退出码非 0: ' + code + ' stderr=' + stderrTail.slice(-800))
  assert.equal(payload.passCount, payload.totalCount)
})
