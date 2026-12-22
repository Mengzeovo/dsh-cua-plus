#requires -Version 7.4
# Offline only. Compile a test copy; never run a witness, provider or application.
[CmdletBinding()]
param([ValidatePattern('^[a-f0-9]{40}$')] [string]$BackendRevision = '7cc40ad1df02a3c6305cb5eb20ca5eb8759b9fb9')
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$repo = (Resolve-Path (Join-Path $PSScriptRoot '../../..')).Path
$backend = $BackendRevision
$native = 'upstream/computer-use/cua-windows/native'
$tree = git -C $repo rev-parse "${backend}:$native"
$pins = @{
    'c977f18200e6b9d22db5dee908d6b96e694e3f06' = @{
        backend = '7cc40ad1df02a3c6305cb5eb20ca5eb8759b9fb9'
        windows = 'c5ea16fe35897725cd20072088bd069180a15fdf03a037582b53bff6f771d2fe'
    }
    '16f5be8a10cfad47087fb2852165b6180fa70421' = @{
        backend = $null
        windows = '8442e43f5ec9fa64675141e44f791f0dcedbc5130f60c8b89b7c6d30a91cd99d'
    }
}
$pin = $pins[$tree]
if (-not $pin -or ($pin.backend -and $backend -cne $pin.backend)) { throw 'Wrong backend tree' }
$driver = git -C $repo rev-parse HEAD
if (git -C $repo status --porcelain -uall) { $driver = 'uncommitted' }
$dir = Join-Path $PSScriptRoot ('.native/' + [Guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $dir
$archive = Join-Path $dir 'input.tar'
# Export from the commit root, exactly as buildPlus does, so root .gitattributes still controls line endings.
git -C $repo archive --format=tar --output=$archive $backend -- "$native/Directory.Build.props" `
    "$native/protocol.schema.json" "$native/entry" "$native/protocol"
tar.exe -xf $archive -C $dir --strip-components=4 --exclude="$native/entry/Program.cs"
$entry = Join-Path $dir 'entry'
if (Test-Path "$entry/Program.cs") { throw 'Unexpected original entry point' }
function Digest([string] $file) { (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant() }

$file = Join-Path $entry 'DesktopWindows.cs'
$original = Digest $file
$resolve = Digest "$entry/Windows.cs"
if ($original -cne '99016ce32194d816f21fdd8f5934ff0f3a87395d8e99b3929fca4a15d03e8ecc' -or
    $resolve -cne $pin.windows) { throw 'Unexpected policy or resolver' }
$text = [IO.File]::ReadAllText($file)
$anchor = '        return length > 0 && !IsExcludedWindowClass(className.ToString(0, length));'
$count = [regex]::Matches($text, [regex]::Escape($anchor)).Count
if ($count -ne 1) { throw 'Ambiguous insertion site' }
$note = '        if (length > 0) global::UwpResolve.Reached(window, processId, session, className.ToString(0, length));'
[IO.File]::WriteAllText($file, $text.Replace($anchor, $note + "`n" + $anchor))
if ([IO.File]::ReadAllText($file).Replace($note + "`n", '') -cne $text) { throw 'Non-additive instrumentation' }
if ((Digest $file) -cne '23db39abb31e12bedd890a9fcca38fcecd50473caa6bd542ae6290c74063b820') { throw 'Unexpected insertion digest' }

# Compile the same identity and read-only sampling code in the independent witness and the probe.
$witness = Join-Path $PSScriptRoot 'Witness.cs'
[IO.File]::WriteAllText("$entry/Program.cs", "#define RESOLVE_PROBE`n#nullable disable`n" + [IO.File]::ReadAllText($witness))
Copy-Item -LiteralPath "$PSScriptRoot/UwpResolve.cs" -Destination "$entry/UwpResolve.cs"
@"
internal static class Source {
    internal const string backendRevision = "$backend", nativeTree = "$tree", driverRevision = "$driver";
    internal const int insertions = $count;
}
"@ | Set-Content -LiteralPath "$entry/Source.g.cs" -Encoding utf8NoBOM
$dotnet = (Get-Command dotnet -ErrorAction SilentlyContinue).Source
if (-not $dotnet) { $dotnet = Join-Path $env:LOCALAPPDATA 'Microsoft/dotnet/dotnet.exe' }
$project = Join-Path $entry 'CuaWindows.csproj'
$nuget = if ($env:NUGET_PACKAGES) { $env:NUGET_PACKAGES } else { Join-Path $env:USERPROFILE '.nuget/packages' }
& $dotnet restore $project --locked-mode --source $nuget
& $dotnet build $project -c Release --no-restore -p:PlatformTarget=x64
$bin = Join-Path $dir '.build/CuaWindows/bin/Release/net48'
$exe = Join-Path $bin 'UwpResolve.exe'
Copy-Item -LiteralPath "$bin/dsh-cua-windows.exe" -Destination $exe
Copy-Item -LiteralPath "$bin/dsh-cua-windows.exe.config" -Destination "$exe.config"
& "$env:SystemRoot/Microsoft.NET/Framework64/v4.0.30319/csc.exe" /nologo /target:exe /platform:x64 `
    /codepage:65001 /r:System.Web.Extensions.dll "/out:$bin/Witness.exe" $witness
[ordered]@{
    backendRevision = $backend; nativeTree = $tree; driverRevision = $driver; insertions = $count; insertion = $note
    windows = $resolve; original = $original; instrumented = Digest $file; archive = Digest $archive
    program = Digest "$entry/Program.cs"; adapter = Digest "$entry/UwpResolve.cs"; witnessSource = Digest $witness
    exe = Digest $exe; witness = Digest "$bin/Witness.exe"; directory = $dir
} | ConvertTo-Json | Tee-Object -FilePath "$dir/probe.json"
