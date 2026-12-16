// 桌面状态：是否锁屏、距上次键鼠输入多久。界面测试只在解锁的桌面上才有意义。
// 注意：Windows 11 锁屏时（LogonUI、LockApp 在运行）输入桌面名仍是 Default，
// DSH 的 getCapabilities().sessionLocked 会报 false，所以这里直接看锁屏进程。
import { spawnSync } from 'node:child_process'

export function desktopState() {
  const script = [
    "Add-Type -Namespace W3 -Name I -MemberDefinition '[StructLayout(LayoutKind.Sequential)] public struct LII { public uint cbSize; public uint dwTime; } [DllImport(\"user32.dll\")] public static extern bool GetLastInputInfo(ref LII p);'",
    '$l = New-Object W3.I+LII; $l.cbSize = 8; [void][W3.I]::GetLastInputInfo([ref]$l)',
    '$idle = [Environment]::TickCount - [int]$l.dwTime',
    '$locked = [bool](Get-Process -Name LogonUI -ErrorAction SilentlyContinue) -or [bool](Get-Process -Name LockApp -ErrorAction SilentlyContinue)',
    "'{0}|{1}' -f $locked, $idle",
  ].join('; ')
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', timeout: 30_000, windowsHide: true })
  const [locked, idle] = (r.stdout ?? '').trim().split(/\r?\n/).at(-1).split('|')
  return { locked: locked === 'True', idleMs: Number(idle) }
}

/**
 * 给 describe 用的 skip 选项：桌面锁定时跳过界面测试。设置 DSH_CUA_ALLOW_LOCKED=1 可以强制运行（结果会标记 locked）。
 */
export function skipIfLocked() {
  if (process.env.DSH_CUA_ALLOW_LOCKED === '1') return false
  return desktopState().locked ? '桌面已锁定：界面测试需要解锁、无人操作的桌面' : false
}
