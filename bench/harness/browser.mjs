// 用独立的临时浏览器配置，以应用窗口模式打开靶子页面。
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { once } from 'node:events'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { browserPath, tmp } from './paths.mjs'

function killByProfile(profile) {
  const escaped = profile.replace(/'/g, "''")
  spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `Get-CimInstance Win32_Process -Filter \"Name='msedge.exe' OR Name='chrome.exe'\" | Where-Object { $_.CommandLine -like '*${escaped}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`,
  ], { stdio: 'ignore', timeout: 20_000 })
}

/**
 * @param {string} url 靶子地址
 * @param {{ browser?: 'edge'|'chrome', width?: number, height?: number, forceAccessibility?: boolean }} options
 *   forceAccessibility（默认开）：用 --force-renderer-accessibility 让页面内容从一开始就进控件树。
 *   不开时 Chromium 要等被读树后才开启网页无障碍，偶尔 30 秒都不出现页面内容，基线数字会被这种抖动淹没；
 *   这个开启过程单独用例测量。
 */
export async function openAppWindow(url, { browser = process.env.DSH_CUA_BROWSER ?? 'edge', width = 900, height = 1000, forceAccessibility = true, position, noBackgrounding = false } = {}) {
  mkdirSync(tmp, { recursive: true })
  const profile = await mkdtemp(join(tmp, `${browser}-`))
  const child = spawn(browserPath(browser), [
    `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-sync',
    `--window-size=${width},${height}`, ...(position ? [`--window-position=${position.x},${position.y}`] : []), ...(forceAccessibility ? ['--force-renderer-accessibility'] : []),
    ...(noBackgrounding ? ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling'] : []),
    `--app=${url}`,
  ], { stdio: 'ignore' })
  return {
    browser,
    pid: child.pid,
    async close() {
      // 浏览器会派生多个进程，只杀主进程不够；按临时配置目录把整组进程都结束掉。
      killByProfile(profile)
      if (child.exitCode === null) await Promise.race([once(child, 'exit'), delay(5000)])
      await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {})
    },
  }
}
