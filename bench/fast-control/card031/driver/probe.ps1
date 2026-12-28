# Out-of-process, restricted to an isolated guest. No launch or forced termination.
param([string]$Root, [int]$HostPid, [int]$Sid, [string]$TaskId, [string]$Scenario,
      [int]$CardPid, [string]$Started, [string]$Window, [switch]$Close)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$os = Get-CimInstance Win32_OperatingSystem
if ($env:COMPUTERNAME -cne 'DSH-CUA-WIN11' -or $env:DSH_CUA_ENV -cne 'vm' -or
    $os.ProductType -ne 1 -or [int]$os.BuildNumber -lt 22000 -or
    (Get-CimInstance Win32_ComputerSystem).Manufacturer -notlike '*VMware*' -or
    (Get-Process -Id $PID).SessionId -ne $Sid -or $Sid -le 0 -or
    $TaskId -cnotmatch '^[a-zA-Z0-9_-]{1,64}$' -or $Scenario -cnotin 'clear','delayed' -or
    (Split-Path $Root -Leaf) -cne ('card031-' + $TaskId) -or
    $env:DSH_HOME -cne (Join-Path $Root 'home') -or $env:DSH_CUA_HOME -cne $env:DSH_HOME) { throw 'Not isolated' }
$filter = "Name='Card031.exe' OR Name='dsh-cua-windows.exe' OR Name='DeepSeek Harness.exe' OR Name='dsh-cua-fixture.exe' OR Name='dsh-cua-fixture03.exe' OR Name='node.exe'"
$all = @(Get-CimInstance Win32_Process -Filter $filter)
$hostRows = @($all | Where-Object ProcessId -eq $HostPid)
if ($hostRows.Count -ne 1 -or $hostRows[0].SessionId -ne $Sid -or
    $hostRows[0].ExecutablePath -cne (Join-Path $Root 'DeepSeek Harness.exe')) { throw 'Wrong host' }
$fixtures = @($all | Where-Object Name -in 'Card031.exe','dsh-cua-fixture.exe','dsh-cua-fixture03.exe')
$card = $null
if ($fixtures.Count -gt 0 -or $Close) {
  $file = Join-Path $Root 'Card031.exe'
  $log = Join-Path $Root 'events.jsonl'
  $argv = @($file, $TaskId, $Scenario, $log) | ForEach-Object { '"?' + [regex]::Escape($_) + '"?' }
  if ($fixtures.Count -ne 1 -or $fixtures[0].ProcessId -ne $CardPid -or $fixtures[0].SessionId -ne $Sid -or
      $fixtures[0].ExecutablePath -cne $file -or $fixtures[0].CommandLine -cnotmatch ('^' + ($argv -join '\s+') + '\s*$')) { throw 'Wrong target' }
  $p = Get-Process -Id $CardPid
  $start = [string]$p.StartTime.ToUniversalTime().Ticks
  $hwnd = [string]$p.MainWindowHandle.ToInt64()
  if ($p.Path -cne $file -or $p.SessionId -ne $Sid -or $start -cne $Started -or $hwnd -cne $Window -or
      $hwnd -notmatch '^[1-9][0-9]*$' -or $p.MainWindowTitle -cne ('Card031-' + $TaskId)) { throw 'Target changed' }
  if ($Close) {
    # Windows PowerShell 5.1: retain a handle while the target is alive. Property access
    # otherwise hides a failed ExitCode getter as null on a process obtained by ID.
    $null = $p.get_Handle()
    if (!$p.CloseMainWindow() -or !$p.WaitForExit(5000)) { throw 'Close unconfirmed' }
    @{pid=$p.Id; start=$start; windowId=$hwnd; exitCode=$p.get_ExitCode()} | ConvertTo-Json -Compress
    return
  }
  $card = @{pid=$p.Id; path=$p.Path; start=$start; windowId=$hwnd; title=$p.MainWindowTitle; taskId=$TaskId; scenario=$Scenario}
}
$helpers = @($all | Where-Object Name -eq 'dsh-cua-windows.exe' | ForEach-Object {
  if ($_.SessionId -ne $Sid) { throw 'Wrong helper session' }
  @{path=$_.ExecutablePath; pid=$_.ProcessId; start=[string]$_.CreationDate.Ticks; server=($_.CommandLine -match '(?:^|\s)--shared-server(?:\s|$)')}
})
$patch = Join-Path $Root 'plus\dev\cua-mcp.patch.yml'
$hosts = @($all | Where-Object Name -eq 'DeepSeek Harness.exe' | ForEach-Object {
  if ($_.SessionId -ne $Sid) { throw 'Wrong host session' }
  $isProfile = $_.CommandLine -match '\s--profile\s+cua-mcp(?:\s|$)'
  if ($isProfile -ne ($_.ProcessId -eq $HostPid)) { throw 'Wrong profile' }
  @{path=$_.ExecutablePath; pid=$_.ProcessId; start=[string]$_.CreationDate.Ticks; profile=$isProfile;
    patch=($_.CommandLine -match '\s--patch'); patchMatched=($_.CommandLine -cmatch ('\s--patch\s+"?' + [regex]::Escape($patch) + '"?$'))}
})
# Only the parent lab controller can be a Node process in this isolated desktop.
$foreign = @($all | Where-Object { $_.Name -eq 'node.exe' -and $_.ProcessId -ne $hostRows[0].ParentProcessId } | Select-Object -ExpandProperty ProcessId)
@{sid=$Sid; helpers=$helpers; hosts=$hosts; foreign=$foreign; card=$card;
  fixtures=@($fixtures | Select-Object ProcessId, ExecutablePath)} | ConvertTo-Json -Depth 5 -Compress
