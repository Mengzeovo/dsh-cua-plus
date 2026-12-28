// 桌面状态：是否锁屏、距上次键鼠输入多久。界面测试只在解锁的桌面上才有意义。
// 锁屏判断用 WTSSessionInfoEx 的 SessionFlags（Windows 10 起 0 = 锁定、1 = 未锁定），再参考 LogonUI 是否在运行。
// 注意两点：
// - 解锁后 LockApp 进程常常还在（线程全部挂起），不能拿它当锁屏的依据；
// - Windows 11 锁屏时输入桌面名仍是 Default，DSH 按输入桌面名判断锁屏，getCapabilities().sessionLocked 会报 false。
import { spawnSync } from 'node:child_process'

let cached
/** 采样结果缓存 10 秒：每次采样都要起一个 PowerShell 进程（约 0.5–1 秒）。 */
export function desktopState() {
  if (cached && Date.now() - cached.at < 10_000) return cached.value
  cached = { at: Date.now(), value: sampleDesktop() }
  return cached.value
}

function desktopCommand() {
  const script = [
    "Add-Type -Namespace W5 -Name S -MemberDefinition '[DllImport(\"wtsapi32.dll\", SetLastError=true)] public static extern bool WTSQuerySessionInformationW(IntPtr server, int sessionId, int infoClass, out IntPtr buffer, out int bytes); [DllImport(\"wtsapi32.dll\")] public static extern void WTSFreeMemory(IntPtr p); [StructLayout(LayoutKind.Sequential)] public struct LII { public uint cbSize; public uint dwTime; } [DllImport(\"user32.dll\")] public static extern bool GetLastInputInfo(ref LII p); [DllImport(\"kernel32.dll\")] public static extern ulong GetTickCount64();'",
    '$sid = (Get-Process -Id $PID).SessionId; $buf = [IntPtr]::Zero; $n = 0; $flags = -1',
    'if ([W5.S]::WTSQuerySessionInformationW([IntPtr]::Zero, $sid, 25, [ref]$buf, [ref]$n)) { $flags = [Runtime.InteropServices.Marshal]::ReadInt32($buf, 16); [W5.S]::WTSFreeMemory($buf) }',
    '$logonUI = [bool](Get-Process -Name LogonUI -ErrorAction SilentlyContinue)',
    '$l = New-Object W5.S+LII; $l.cbSize = 8; $sampled = [W5.S]::GetLastInputInfo([ref]$l); $tick = [W5.S]::GetTickCount64()',
    "'{0}|{1}|{2}|{3}|{4}' -f $flags, $logonUI, $sampled, $tick, $l.dwTime",
  ].join('; ')
  return ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', timeout: 30_000, windowsHide: true }]
}

function parseDesktop(stdout) {
  const row = /^(-1|0|1)\|(True|False)\|(True|False)\|([0-9]+)\|([0-9]+)$/.exec((stdout ?? '').trim())
  if (!row) throw new Error('invalid desktop sample')
  const [, flags, logon, sampled, tick, last] = row
  const sessionFlags = Number(flags), logonUI = logon === 'True'
  const uptimeMs = Number(tick), raw = Number(last)
  if (!Number.isSafeInteger(uptimeMs) || raw > 0xffffffff) throw new Error('invalid desktop sample')
  // dwTime 是 32 位无符号计数。只接受可判定方向的差，避免把失败或未来时间当成长时间空闲。
  const lastInputTick = sampled === 'True' ? raw : null
  const age = (uptimeMs - raw) >>> 0
  const idleMs = lastInputTick !== null && raw <= uptimeMs && age < 0x80000000 ? age : null
  return { locked: sessionFlags === 0 || logonUI, sessionFlags, logonUI, idleMs, uptimeMs, lastInputTick }
}

function sampleDesktop() {
  return parseDesktop(spawnSync(...desktopCommand()).stdout)
}

// No memoisation: the guest must keep reading fixture output while this check runs.
export async function sampleDesktopAsync(run) {
  return parseDesktop(await run(...desktopCommand()))
}

/**
 * 给 describe 用的 skip 选项：桌面锁定时跳过界面测试。设置 DSH_CUA_ALLOW_LOCKED=1 可以强制运行（结果会标记 locked）。
 */
export function skipIfLocked() {
  if (process.env.DSH_CUA_ALLOW_LOCKED === '1') return false
  return desktopState().locked ? '桌面已锁定：界面测试需要解锁、无人操作的桌面' : false
}
