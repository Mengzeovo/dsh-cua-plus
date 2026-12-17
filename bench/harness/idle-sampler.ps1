# 每 100 毫秒记录一次“距上次键鼠输入的毫秒数”，用来和操作耗时对照。用法：pwsh -File harness/idle-sampler.ps1 <输出文件> <秒数>
param([string]$Out, [int]$Seconds = 30)
Add-Type -Namespace W -Name U -MemberDefinition '[StructLayout(LayoutKind.Sequential)] public struct LII { public uint cbSize; public uint dwTime; } [DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref LII p);'
$l = New-Object W.U+LII; $l.cbSize = 8
$until = (Get-Date).AddSeconds($Seconds)
$lines = New-Object System.Collections.Generic.List[string]
while ((Get-Date) -lt $until) {
  [void][W.U]::GetLastInputInfo([ref]$l)
  $idle = [Environment]::TickCount - [int]$l.dwTime
  $lines.Add(('{0},{1}' -f [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(), $idle))
  Start-Sleep -Milliseconds 100
}
Set-Content -LiteralPath $Out -Value $lines
