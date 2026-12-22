#requires -Version 7.4
# Offline build only: no package signing, registration, activation, downloads or VM access.
[CmdletBinding()]
param([Parameter(Mandatory)][ValidatePattern('^rc4-[0-9a-f]{8}-[0-9a-f]{4}$')] [string]$RunId)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
if ($RunId -cnotmatch '^rc4-[0-9a-f]{8}-[0-9a-f]{4}$') { throw 'Invalid ID' }
$base = Join-Path $PSScriptRoot ".native/$RunId"
$layout = Join-Path $base 'uwp'
if (Test-Path -LiteralPath $base) { throw 'Refusing to reuse an existing build directory' }
$null = New-Item -ItemType Directory -Path $layout
$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio/Installer/vswhere.exe'
$vs = & $vswhere -products '*' -version '[16.0,17.0)' -latest -requires Microsoft.VisualStudio.ComponentGroup.UWP.VC -property installationPath
$vc = Join-Path $vs 'VC/Tools/MSVC/14.29.30133'
$kits = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits/10'
$sdk = '10.0.22621.0'
$bin = Join-Path $vc 'bin/Hostx64/x64'
$includes = @('/I' + $vc + '/include')
foreach ($folder in 'ucrt','shared','um','winrt','cppwinrt') { $includes += "/I$kits/Include/$sdk/$folder" }
$libs = @("/LIBPATH:$vc/lib/x64/store", "/LIBPATH:$vc/lib/x64", "/LIBPATH:$kits/Lib/$sdk/ucrt/x64", "/LIBPATH:$kits/Lib/$sdk/um/x64")
& "$bin/cl.exe" /nologo /std:c++17 /EHsc /permissive- /utf-8 /O2 /MD /DUNICODE /D_UNICODE `
    /DWINAPI_FAMILY=WINAPI_FAMILY_APP /D_WIN32_WINNT=0x0A00 @includes "/Fo$base/UwpFixture.obj" `
    "/Fe$layout/UwpFixture.exe" "$PSScriptRoot/UwpFixture.cpp" /link /SUBSYSTEM:WINDOWS /APPCONTAINER `
    /MACHINE:X64 @libs WindowsApp.lib
& "$bin/dumpbin.exe" /nologo /dependents "$layout/UwpFixture.exe"

$manifest = [IO.File]::ReadAllText("$PSScriptRoot/AppxManifest.xml.in").Replace('RUNID', $RunId)
[IO.File]::WriteAllText("$layout/AppxManifest.xml", $manifest)
Add-Type -AssemblyName System.Drawing
foreach ($logo in @(@('Tile',150,150), @('Icon',44,44), @('StoreLogo',50,50), @('Splash',620,300))) {
    $bitmap = [Drawing.Bitmap]::new($logo[1], $logo[2])
    $graphics = [Drawing.Graphics]::FromImage($bitmap)
    try {
        $graphics.Clear([Drawing.Color]::FromArgb(0,85,86))
        $graphics.FillRectangle([Drawing.Brushes]::White, 10, 10, 24, 24)
        $bitmap.Save((Join-Path $layout ($logo[0] + '.png')), [Drawing.Imaging.ImageFormat]::Png)
    } finally { $graphics.Dispose(); $bitmap.Dispose() }
}
& "$kits/bin/$sdk/x64/MakeAppx.exe" pack /d $layout /p "$base/UwpFixture.appx"
& node "$PSScriptRoot/verify-fixture.mjs" $RunId

# Compare the exact package payload with the checked loose layout, including generated images.
$zip = [IO.Compression.ZipFile]::OpenRead("$base/UwpFixture.appx")
try {
    $allowed = @('AppxManifest.xml','Icon.png','Splash.png','StoreLogo.png','Tile.png','UwpFixture.exe')
    $expected = $allowed + @('AppxBlockMap.xml','[Content_Types].xml')
    if (Compare-Object $expected $zip.Entries.FullName -CaseSensitive) { throw 'Unexpected package contents' }
    foreach ($file in $allowed) {
        $stream = $zip.GetEntry($file).Open()
        try { $digest = (Get-FileHash -InputStream $stream).Hash } finally { $stream.Dispose() }
        if ($digest -ne (Get-FileHash -LiteralPath (Join-Path $layout $file)).Hash) { throw "Package mismatch: $file" }
        Write-Output "$file $digest"
    }
} finally { $zip.Dispose() }

# A separate x64 observer; not part of the UWP package and never launched by this build.
& "$env:SystemRoot/Microsoft.NET/Framework64/v4.0.30319/csc.exe" /nologo /target:exe /platform:x64 `
    /codepage:65001 /r:System.Web.Extensions.dll "/out:$base/Witness.exe" (Join-Path $PSScriptRoot 'Witness.cs')
Get-FileHash -LiteralPath "$base/Witness.exe" | Format-List
