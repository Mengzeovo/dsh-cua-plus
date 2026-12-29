[CmdletBinding()]
param(
  [Parameter(Mandatory=$true)][string]$BundleShare,
  [Parameter(Mandatory=$true)][string]$GuestBaseDir,
  [Parameter(Mandatory=$true)][int]$TaskIndex,
  [switch]$StockOnce,
  [string]$NodeExe = 'C:\tools\nodejs\node.exe',
  [string]$ExpectedMachine = 'DSH-CUA-WIN11',
  [string]$GuestScriptRel = 'bench/fast-control/card031/lab/guest-task.mjs',
  [string]$DoctorScriptRel = 'bench/fast-control/card031/lab/doctor.mjs'
)

$ErrorActionPreference = 'Stop'
function Write-Utf8NoBom([string]$Path, [string]$Text) {
  $enc = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText($Path, $Text, $enc)
}
function Get-Sha([string]$Path) { (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant() }
function Original-Hashes {
  $base = 'C:\DeepseekHarness'
  $h = @{}
  foreach ($rel in @('DeepSeek Harness.exe', 'resources\app.asar', 'resources\app.asar.unpacked\dsh\node_modules\@deepseek-ai\dsh-cua-windows\native\bin\win-x64\dsh-cua-windows.exe')) {
    $p = Join-Path $base $rel
    $h[$rel] = $(if (Test-Path -LiteralPath $p) { Get-Sha $p } else { $null })
  }
  return $h
}
function Quote-Arg([string]$s) {
  if ($null -eq $s) { return '""' }
  return '"' + $s.Replace('"', '\"') + '"'
}
function Invoke-Native([string]$Exe, [string[]]$Arguments, [string]$WorkDir, [string]$OutFile = $null, [string]$ErrFile = $null) {
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $Exe
  $psi.Arguments = ($Arguments | ForEach-Object { Quote-Arg ([string]$_) }) -join ' '
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.WorkingDirectory = $WorkDir
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $p = [System.Diagnostics.Process]::Start($psi)
  $ot = $p.StandardOutput.ReadToEndAsync()
  $et = $p.StandardError.ReadToEndAsync()
  $p.WaitForExit()
  $code = $p.ExitCode
  if ($OutFile) { Write-Utf8NoBom $OutFile $ot.Result }
  if ($ErrFile) { Write-Utf8NoBom $ErrFile $et.Result }
  return [int]$code
}
# Only an explicit policy refusal can set a link reason. Never infer it from exception text.
function Stop-TaskLink([hashtable]$Step, [string]$Reason) {
  $Step.operation = 'Get-TaskLinks'
  $Step.reason = $Reason
  throw 'Invalid task link'
}
# pnpm 11 prefers relative directory symlinks on Windows, falling back to absolute
# junctions on EPERM. Match the literal pair, never resolve an untrusted target.
function Get-PnpmLink($Entry, [string]$TaskRoot, [bool]$Plus, [hashtable]$Step) {
  $rel = $Entry.FullName.Substring($TaskRoot.Length + 1).Replace('\','/')
  if ([string]::Equals($rel, 'home/profiles/cua-mcp/node_modules/dsh-cua-plus', [StringComparison]::Ordinal)) {
    $expected = Join-Path $TaskRoot 'plus'
    $relative = '..\..\..\..\plus'
  } elseif ($rel -cmatch '^home/store/v11/projects/[a-f0-9]{32}\z') {
    $expected = Join-Path $TaskRoot 'home\profiles\cua-mcp'
    $relative = '..\..\..\profiles\cua-mcp'
  } else { Stop-TaskLink $Step 'UNKNOWN_LINK' }

  $type = $Entry.LinkType
  if ([string]::IsNullOrEmpty($type)) { Stop-TaskLink $Step 'LINK_TYPE_UNAVAILABLE' }
  if (!$Entry.PSIsContainer -or !($Entry.Attributes -band [IO.FileAttributes]::Directory)) { Stop-TaskLink $Step 'WRONG_LINK_TYPE' }
  $symlink = $Plus -and $type -ceq 'SymbolicLink'
  if (!$symlink -and $type -cne 'Junction') { Stop-TaskLink $Step 'WRONG_LINK_TYPE' }
  $targets = @($Entry.Target)
  if ($targets.Count -ne 1 -or $targets[0] -isnot [string]) { Stop-TaskLink $Step 'WRONG_TARGET_COUNT' }
  if ($symlink) {
    if (![string]::Equals($targets[0], $relative, [StringComparison]::Ordinal)) { Stop-TaskLink $Step 'WRONG_SYMLINK_TARGET' }
  } elseif (![string]::Equals($targets[0], $expected, [StringComparison]::OrdinalIgnoreCase)) {
    Stop-TaskLink $Step 'WRONG_JUNCTION_TARGET'
  }
  [pscustomobject]@{ Path = $Entry.FullName; Symlink = $symlink; Expected = $expected }
}
# Windows PowerShell 5.1 may follow directory links during recursive removal.
# Walk ordinary directories only, and validate the entire set before detaching any link.
function Get-TaskLinks([string]$Path, [string]$TaskRoot, [hashtable]$Step, [bool]$Plus) {
  try { $item = Get-Item -Force -LiteralPath $Path } catch { $Step.operation = 'Get-Item'; throw }
  if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { Stop-TaskLink $Step 'UNEXPECTED_ROOT_LINK' }
  try { $children = Get-ChildItem -LiteralPath $Path -Force } catch { $Step.operation = 'Get-ChildItem'; throw }
  foreach ($entry in $children) {
    if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) {
      Get-PnpmLink $entry $TaskRoot $Plus $Step
    } elseif ($entry.PSIsContainer) {
      Get-TaskLinks $entry.FullName $TaskRoot $Step $Plus
    }
  }
}
# Keep the transfer receipt free of error messages, target names and paths.
function Get-TaskCleanupReason([System.Exception]$Exception) {
  # Match complete HRESULTs, including errors wrapped by Directory.Delete.
  switch ($Exception.GetBaseException().HResult.ToString('X8')) {
    '80070005' { return 'ACCESS_DENIED' }
    '80070020' { return 'SHARING_VIOLATION' }
    '80070021' { return 'LOCK_VIOLATION' }
    '80070091' { return 'DIRECTORY_NOT_EMPTY' }
    '800700CE' { return 'PATH_TOO_LONG' }
    default { return 'OTHER' }
  }
}
function Emit-Base64Chunks([string]$Text) {
  $b64 = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($Text))
  for ($i = 0; $i -lt $b64.Length; $i += 60000) {
    $len = [Math]::Min(60000, $b64.Length - $i)
    Write-Output ('CUA:' + $b64.Substring($i, $len))
  }
}

# VMware can retain a shared reader after the guest exits. Allow the owner to
# remove its staging files; the guest only opens existing files for reading.
function Read-SharedJson([string]$Name) {
  $path = Join-Path $BundleShare $Name
  $share = [IO.FileShare]::Read -bor [IO.FileShare]::Delete
  $stream = [IO.File]::Open($path, [IO.FileMode]::Open, [IO.FileAccess]::Read, $share)
  try {
    $reader = [IO.StreamReader]::new($stream, [Text.Encoding]::UTF8)
    try { $json = $reader.ReadToEnd() } finally { $reader.Dispose() }
  } finally { $stream.Dispose() }
  $json | ConvertFrom-Json
}

$expectedOrder = @(@('clear','S'), @('clear','P'), @('delayed','P'), @('delayed','S'))
$plan = Read-SharedJson 'plan.json'
# The command and the read-only plan must agree before creating a guest directory.
if ($StockOnce) {
  if ($plan.mode -isnot [string] -or $plan.mode -cne 'stock-once') { throw 'PLAN_REJECTED: single mode' }
  $count = 1
} else {
  if ($plan.PSObject.Properties['mode']) { throw 'PLAN_REJECTED: unexpected mode' }
  $count = $expectedOrder.Count
}
if ($TaskIndex -lt 1 -or $TaskIndex -gt $count -or $plan.tasks -isnot [array] -or $plan.tasks.Count -ne $count -or
    $plan.batchId -isnot [string] -or $plan.batchId -cnotmatch '^[A-Za-z0-9][A-Za-z0-9-]{1,31}\z') {
  throw 'PLAN_REJECTED: invalid scope'
}
for ($i = 0; $i -lt $count; $i++) {
  $entry = $plan.tasks[$i]
  $expectedId = 'c031-' + $plan.batchId + '-' + ($i + 1)
  if (($entry.index -isnot [int] -and $entry.index -isnot [long]) -or $entry.index -ne $i -or
      $entry.taskId -isnot [string] -or $entry.taskId -cne $expectedId -or
      $entry.scenario -isnot [string] -or $entry.scenario -cne $expectedOrder[$i][0] -or
      $entry.side -isnot [string] -or $entry.side -cne $expectedOrder[$i][1]) {
    throw 'PLAN_REJECTED: task identity'
  }
}
$task = $plan.tasks[$TaskIndex - 1]
$root = Join-Path $GuestBaseDir ('card031-' + $task.taskId)
if (Test-Path -LiteralPath $root) { throw "Fresh root already exists: $root" }
if (Test-Path -LiteralPath $GuestBaseDir) { throw 'New guest base required' }
$before = Original-Hashes
$sw = [System.Diagnostics.Stopwatch]::StartNew()
$guestExit = $null
$emitted = $false
$cleaned = $false
$remainingIds = @()
try {
  $machineName = if ($env:COMPUTERNAME) { $env:COMPUTERNAME } else { (Get-CimInstance Win32_ComputerSystem).Name }
  if ($machineName -ne $ExpectedMachine) { throw "Unexpected machine: $machineName" }
  New-Item -ItemType Directory -Path $GuestBaseDir -Force | Out-Null
  New-Item -ItemType Directory -Path $root | Out-Null
  $root = (Resolve-Path -LiteralPath $root).ProviderPath
  foreach ($f in @('source.tar', 'manifest.json')) { Copy-Item -LiteralPath (Join-Path $BundleShare $f) -Destination (Join-Path $root $f) }
  $srcManifest = Get-Content -LiteralPath (Join-Path $root 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
  if ((Get-Sha (Join-Path $root 'source.tar')) -ne $srcManifest.archive) { throw "source.tar sha mismatch" }
  if ($srcManifest.revision -ne $plan.revision) { throw "source manifest revision mismatch" }
  $tarExe = Join-Path $env:SystemRoot 'System32\tar.exe'
  if (-not (Test-Path -LiteralPath $tarExe)) { $tarExe = 'tar.exe' }
  $tarCode = Invoke-Native $tarExe @('-xf', (Join-Path $root 'source.tar'), '-C', $root) $root
  if ($tarCode -ne 0) { throw "tar extract failed: $tarCode" }
  Copy-Item -LiteralPath (Join-Path $BundleShare 'Card031.exe') -Destination (Join-Path $root 'Card031.exe')
  $bm = Read-SharedJson 'bundle-manifest.json'
  if ((Get-Sha (Join-Path $root 'Card031.exe')) -ne $bm.targetSha256) { throw "Card031.exe sha mismatch" }
  if ($bm.revision -ne $plan.revision) { throw "bundle revision mismatch" }
  Copy-Item -LiteralPath (Join-Path $BundleShare 'plus') -Destination (Join-Path $root 'plus') -Recurse
  if ($bm.sourceArchive -ne $srcManifest.archive) { throw 'Source digest mismatch' }
  if (-not $bm.plusFiles) { throw 'Missing Plus manifest' }
  foreach ($prop in $bm.plusFiles.PSObject.Properties) {
    if ((Get-Sha (Join-Path (Join-Path $root 'plus') $prop.Name)) -ne $prop.Value) { throw 'Plus hash mismatch' }
  }
  $rtManifest = Read-SharedJson 'runtime-manifest.json'
  $rtProps = $rtManifest.PSObject.Properties
  foreach ($prop in $rtProps) {
    $rel = [string]$prop.Name -replace '/', '\'
    if ($rel.StartsWith('bench\') -or $rel.StartsWith('plus\') -or $rel -eq 'source.tar' -or $rel -eq 'Card031.exe') { throw "Runtime whitelist overlaps source: $rel" }
    $dst = Join-Path $root $rel
    $dstDir = Split-Path -Parent $dst
    if (-not (Test-Path -LiteralPath $dstDir)) { New-Item -ItemType Directory -Path $dstDir -Force | Out-Null }
    Copy-Item -LiteralPath (Join-Path (Join-Path $BundleShare 'runtime') $rel) -Destination $dst
    if ((Get-Sha $dst) -ne ([string]$prop.Value).ToLowerInvariant()) { throw "Runtime file sha mismatch: $rel" }
  }
  if (Test-Path -LiteralPath (Join-Path $root 'home')) { throw "Fresh home must not pre-exist" }
  if (Test-Path -LiteralPath (Join-Path $root 'events.jsonl')) { throw "Stale events.jsonl" }
  $docCode = Invoke-Native $NodeExe @((Join-Path $root ($DoctorScriptRel -replace '/','\')), (Join-Path $root 'doctor.json')) $root (Join-Path $root 'doctor-stdout.log') (Join-Path $root 'doctor-stderr.log')
  if ($docCode -ne 0) { throw "Guest doctor failed: $docCode" }
  $cardPre = @(Get-CimInstance Win32_Process -Filter "Name='Card031.exe'")
  if ($cardPre.Count -ne 0) { throw "Pre-launch Card031.exe present" }
  $inputObj = @{
    taskId = $task.taskId; side = $task.side; scenario = $task.scenario;
    batchId = $plan.batchId; revision = $plan.revision; root = $root;
    doctor = (Get-Content -LiteralPath (Join-Path $root 'doctor.json') -Raw -Encoding UTF8 | ConvertFrom-Json);
    expectedFiles = @{ archive = $bm.sourceArchive; target = $bm.targetSha256; electronExe = $bm.electronExeSha256; asar = $bm.appAsarSha256 };
    signalTimeoutMs = 45000;
    hostEntryRel = 'bench/fast-control/card031/host/entry.mjs'
  }
  Write-Utf8NoBom (Join-Path $root 'lab-input.json') ($inputObj | ConvertTo-Json -Depth 12)
  $guestExit = Invoke-Native $NodeExe @((Join-Path $root ($GuestScriptRel -replace '/','\')), '--input', (Join-Path $root 'lab-input.json')) $root (Join-Path $root 'guest-stdout.log') (Join-Path $root 'guest-stderr.log')
} catch {
  Write-Output ('RUNNER-ERROR:' + ($_.Exception.Message -replace '[\r\n]+', ' '))
} finally {
  $evRoot = Join-Path $root 'lab-receipt.json'
  $evHost = Join-Path $root 'host-result.json'
  $evEvents = Join-Path $root 'events.jsonl'
  $ev = @{
    taskId = $task.taskId;
    labReceipt = $(if (Test-Path -LiteralPath $evRoot) { Get-Content -LiteralPath $evRoot -Raw -Encoding UTF8 | ConvertFrom-Json } else { $null });
    hostResult = $(if (Test-Path -LiteralPath $evHost) { Get-Content -LiteralPath $evHost -Raw -Encoding UTF8 | ConvertFrom-Json } else { $null });
    eventsText = $(if (Test-Path -LiteralPath $evEvents) { [System.IO.File]::ReadAllText($evEvents) } else { $null });
  }
  $stPath = Join-Path $root 'guest-stdout.log'
  $stText = ''
  if (Test-Path -LiteralPath $stPath) { $tmpSt = [System.IO.File]::ReadAllText($stPath); if ($null -ne $tmpSt) { $stText = $tmpSt } }
  $stdoutTail = if ($stText.Length -gt 4000) { $stText.Substring(0, 4000) } else { $stText }
  $ev['stdoutTail'] = $stdoutTail
  $sePath = Join-Path $root 'guest-stderr.log'
  $seText = ''
  if (Test-Path -LiteralPath $sePath) { $tmpSe = [System.IO.File]::ReadAllText($sePath); if ($null -ne $tmpSe) { $seText = $tmpSe } }
  $ev['stderrTail'] = if ($seText.Length -gt 4000) { $seText.Substring(0, 4000) } else { $seText }
  Emit-Base64Chunks ($ev | ConvertTo-Json -Depth 30 -Compress)
  $self = $PID
  $parentId = (Get-CimInstance Win32_Process -Filter "ProcessId=$PID").ParentProcessId
  $running = @(Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $self -and $_.ProcessId -ne $parentId -and (( $_.ExecutablePath -and $_.ExecutablePath.StartsWith($root + '\', [System.StringComparison]::OrdinalIgnoreCase) ) -or ( $_.CommandLine -and $_.CommandLine.Contains($root) ) -or $_.Name -eq 'Card031.exe' ) })
  $remainingIds = @($running | ForEach-Object { [int]$_.ProcessId })
  $taskCleanupFailure = $null
  if ($remainingIds.Count -eq 0 -and (Test-Path -LiteralPath $root)) {
    $rp = (Resolve-Path -LiteralPath $root).ProviderPath
    if ($rp -eq $root -and (Split-Path -Leaf $rp) -eq ('card031-' + $task.taskId) -and (Split-Path -Parent $rp) -eq $GuestBaseDir.TrimEnd('\')) {
      try {
        $step = @{ stage = 'validate-links'; operation = 'UNKNOWN' }
        $links = @(Get-TaskLinks $root $root $step ($task.side -ceq 'P'))
        # Only inspect fixed in-tree destinations after rejecting all unexpected reparse points.
        foreach ($link in $links) {
          if ($link.Symlink -and ![IO.Directory]::Exists($link.Expected)) {
            $step.operation = 'Directory.Exists'
            $step.reason = 'UNVERIFIED_LINK_DESTINATION'
            throw 'Unverified link destination'
          }
        }
        foreach ($link in $links) {
          $stage = if ($link.Symlink) { 'detach-symlink' } else { 'detach-junction' }
          $step = @{ stage = $stage; operation = 'Directory.Delete' }
          [IO.Directory]::Delete($link.Path, $false)
        }
        $step = @{ stage = 'remove-tree'; operation = 'Remove-Item' }
        Remove-Item -LiteralPath $root -Recurse -Force
      } catch {
        Write-Output 'RUNNER-ERROR:TASK_CLEANUP_REFUSED'
        if (!$step.ContainsKey('reason')) { $step.reason = Get-TaskCleanupReason $_.Exception }
        $taskCleanupFailure = $step
      }
    }
  }
  $cleaned = -not (Test-Path -LiteralPath $root)
  $baseCleaned = $false
  if ($cleaned -and (Test-Path -LiteralPath $GuestBaseDir) -and @((Get-ChildItem -LiteralPath $GuestBaseDir -Force)).Count -eq 0) {
    Remove-Item -LiteralPath $GuestBaseDir -Force
  }
  if (-not (Test-Path -LiteralPath $GuestBaseDir)) { $baseCleaned = $true }
  $after = Original-Hashes
  $dailyUntouched = (($before | ConvertTo-Json -Compress) -eq ($after | ConvertTo-Json -Compress))
  if ($ExpectedMachine -eq 'DSH-CUA-WIN11' -and $before.Values -contains $null) { $dailyUntouched = $false }
  $end = @{ taskId = $task.taskId; batchId = $plan.batchId; remaining = @($remainingIds); cleaned = $cleaned; baseCleaned = $baseCleaned; dailyUntouched = $dailyUntouched; guestExitCode = $guestExit; guestDurationMs = [int64]$sw.ElapsedMilliseconds }
  if ($taskCleanupFailure) { $end['taskCleanupFailure'] = $taskCleanupFailure }
  Write-Output ('END:' + ($end | ConvertTo-Json -Compress))
}
exit 0
