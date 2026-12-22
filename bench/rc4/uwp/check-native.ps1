#requires -Version 7.4
# Pure class policy check. Compile a detached, locked copy; never run a desktop helper.
[CmdletBinding()]
param([ValidatePattern('^[a-f0-9]{40}$')] [string]$BackendRevision)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$root = (Resolve-Path (Join-Path $PSScriptRoot '../../..')).Path
$driver = git -C $root rev-parse HEAD
if (-not $BackendRevision) { $BackendRevision = $driver }
$native = 'upstream/computer-use/cua-windows/native'
$tree = git -C $root rev-parse "${BackendRevision}:$native"
$dotnet = (Get-Command dotnet -ErrorAction SilentlyContinue).Source
if (-not $dotnet) { $dotnet = Join-Path $env:LOCALAPPDATA 'Microsoft/dotnet/dotnet.exe' }
$dir = Join-Path $PSScriptRoot ('.native/' + [Guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $dir
$archive = Join-Path $dir 'input.tar'
Write-Output "backendRevision=$BackendRevision driverRevision=$driver nativeTree=$tree"
# Export from the commit root, exactly as buildPlus does, so root .gitattributes still controls line endings.
git -C $root archive --format=tar --output=$archive $BackendRevision -- "$native/Directory.Build.props" `
    "$native/protocol.schema.json" "$native/entry" "$native/protocol"
tar.exe -xf $archive -C $dir --strip-components=4 --exclude="$native/entry/Program.cs"
$main = Join-Path $dir 'entry/Program.cs'
if (Test-Path $main) { throw 'Unexpected production entry point' }
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'NativeChecks.cs') -Destination $main
$project = Join-Path $dir 'entry/CuaWindows.csproj'
# Resolve only from the existing local cache. No network or dependency upgrades.
& $dotnet restore $project --locked-mode --source $dir
& $dotnet build $project -c Release --no-restore
# Give the check a distinct process name. Program.cs above is the sole entry point.
$bin = Join-Path $dir '.build/CuaWindows/bin/Release/net48'
$exe = Join-Path $bin 'UwpChecks.exe'
Copy-Item -LiteralPath (Join-Path $bin 'dsh-cua-windows.exe') -Destination $exe
Copy-Item -LiteralPath (Join-Path $bin 'dsh-cua-windows.exe.config') -Destination "$exe.config"
Get-FileHash $main, (Join-Path $dir 'entry/DesktopWindows.cs'), $exe | Format-List
& $exe
exit $LASTEXITCODE
