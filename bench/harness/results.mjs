// 把每次运行的指标写进 results/runs/，并提供简单统计。
import { mkdirSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import os from 'node:os'
import { join } from 'node:path'
import { dshCli, dshExe, root } from './paths.mjs'
import { desktopState } from './desktop.mjs'

/** 正在运行的 Windows 辅助程序路径，用来确认这次结果确实来自被测的后端。 */
function helperPaths() {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "Get-CimInstance Win32_Process -Filter \"Name='dsh-cua-windows.exe'\" | ForEach-Object { $_.ExecutablePath } | Sort-Object -Unique"],
    { encoding: 'utf8', timeout: 30_000, windowsHide: true })
  return (r.stdout ?? '').trim().split(/\r?\n/).filter(Boolean)
}

let version
/** 被测 DSH 的版本，只查一次。 */
export function dshVersion() {
  if (version !== undefined) return version
  const r = spawnSync(dshExe, ['--expose-internals', dshCli, '--version'], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', timeout: 30_000, windowsHide: true,
  })
  version = (r.stdout ?? '').trim() || 'unknown'
  return version
}

const round = v => Math.round(v * 10) / 10
/** 最近秩法的分位数：p 分位取排序后第 ceil(p·n) 个值。 */
export function stats(values) {
  const s = [...values].sort((a, b) => a - b)
  const at = p => s[Math.max(0, Math.ceil(p * s.length) - 1)]
  const sum = s.reduce((a, b) => a + b, 0)
  return { n: s.length, p50: round(at(0.5)), p95: round(at(0.95)), max: round(s.at(-1)), mean: round(sum / s.length), sum: round(sum) }
}

/** 写一条运行记录，返回文件路径。 */
export async function record(caseId, data) {
  const dir = join(root, 'results', 'runs')
  mkdirSync(dir, { recursive: true })
  const at = new Date().toISOString()
  const file = join(dir, `${at.replace(/[:.]/g, '-')}-${caseId}.json`)
  const cpu = os.cpus()
  writeFileSync(file, JSON.stringify({
    caseId, at, dsh: dshVersion(), env: process.env.DSH_CUA_ENV ?? 'host',
    variant: process.env.DSH_CUA_VARIANT ?? 'native', patch: process.env.DSH_CUA_PATCH ?? null,
    node: process.version, desktop: desktopState(), helpers: helperPaths(),
    host: { platform: process.platform, release: os.release(), cpu: cpu[0]?.model, cores: cpu.length },
    ...data,
  }, null, 2))
  return file
}
