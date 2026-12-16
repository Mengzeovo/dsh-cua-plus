// 原生窗口靶子：用 .NET Framework 自带的 csc 编译 fixtures/win/Fixture.cs，启动后从标准输出读取控件事件。
// 靶子是独立的 dsh-cua-fixture.exe，应用身份就是这个 exe 的路径，授权只放行它。
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { once } from 'node:events'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { root, tmp } from './paths.mjs'

const framework = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319'
const source = join(root, 'fixtures', 'win', 'Fixture.cs')
export const nativeFixtureExe = join(tmp, 'bin', 'dsh-cua-fixture.exe')

/** 源码比 exe 新或 exe 不存在时重新编译。 */
export function ensureNativeFixture() {
  if (existsSync(nativeFixtureExe) && statSync(nativeFixtureExe).mtimeMs >= statSync(source).mtimeMs) return nativeFixtureExe
  mkdirSync(join(tmp, 'bin'), { recursive: true })
  const wpf = join(framework, 'WPF')
  const r = spawnSync(join(framework, 'csc.exe'), [
    '/nologo', '/target:exe', '/codepage:65001', `/out:${nativeFixtureExe}`,
    '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll', `/r:${join(framework, 'System.Xaml.dll')}`,
    `/r:${join(wpf, 'PresentationFramework.dll')}`, `/r:${join(wpf, 'PresentationCore.dll')}`, `/r:${join(wpf, 'WindowsBase.dll')}`,
    source,
  ], { encoding: 'utf8', windowsHide: true })
  if (r.status !== 0) throw new Error(`编译原生靶子失败：\n${r.stdout}\n${r.stderr}`)
  return nativeFixtureExe
}

/**
 * 启动原生靶子。返回和网页靶子相同的接口：title、state（每个控件的最新值）、events、waitFor、waitForField、close。
 * @param {{ mode: 'forms'|'forms-dpi'|'wpf'|'drag', position?: { x: number, y: number }, size?: { width: number, height: number } }} options
 */
export async function startNativeFixture({ mode, position = { x: 120, y: 120 }, size = { width: 520, height: 360 } }) {
  const exe = ensureNativeFixture()
  const title = `dsh-cua ${mode} ${randomBytes(3).toString('hex')}`
  // 不能用 windowsHide：它会让进程的第一个窗口以隐藏状态出现。
  const child = spawn(exe, [mode, title, String(position.x), String(position.y), String(size.width), String(size.height)], { stdio: ['ignore', 'pipe', 'pipe'] })
  const state = {}
  const events = []
  let stderr = ''
  child.stderr.setEncoding('utf8').on('data', d => { stderr += d })
  createInterface({ input: child.stdout }).on('line', line => {
    try {
      const e = JSON.parse(line)
      state[e.field] = e.value
      events.push({ ...e, at: Date.now() })
    } catch {}
  })
  const waitFor = async (field, value, timeoutMs = 5000) => {
    const until = Date.now() + timeoutMs
    while (state[field] !== value && Date.now() < until) await delay(25)
    return state[field]
  }
  const waitForField = async (field, timeoutMs = 5000) => {
    const until = Date.now() + timeoutMs
    while (state[field] === undefined && Date.now() < until) await delay(25)
    return state[field]
  }
  if (await waitForField('ready', 15_000) === undefined) {
    child.kill()
    throw new Error(`原生靶子没有启动：${stderr.slice(0, 500)}`)
  }
  return {
    title, state, events, waitFor, waitForField, pid: child.pid,
    async close() {
      if (child.exitCode === null) { child.kill(); await Promise.race([once(child, 'exit'), delay(5000)]) }
    },
  }
}
/**
 * 模拟“用户正在用电脑”：durationMs 内每隔 intervalMs 把系统鼠标来回移动 1 像素。这是真实的系统输入，运行前要先告知用户。
 * 返回 { done: Promise<number>（移动次数）, stop() }。
 */
export async function startJiggle({ durationMs, intervalMs }) {
  const exe = ensureNativeFixture()
  const child = spawn(exe, ['jiggle', 'jiggle', String(durationMs), String(intervalMs)], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
  let ticks
  let ready
  const readyPromise = new Promise(r => { ready = r })
  createInterface({ input: child.stdout }).on('line', line => {
    try { const e = JSON.parse(line); if (e.field === 'ready') ready(); if (e.field === 'done') ticks = Number(e.value) } catch {}
  })
  await Promise.race([readyPromise, delay(10_000)])
  return {
    done: once(child, 'exit').then(() => ticks),
    stop() { if (child.exitCode === null) child.kill() },
  }
}
