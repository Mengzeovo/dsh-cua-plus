// Guest-only observations, separate from the executable lab entry point.
import { execFile } from 'node:child_process'
import { sampleDesktopAsync } from '../../harness/desktop.mjs'
import { checkDesktop } from './guard.mjs'
import { run } from './runtime.mjs'

const psArgs = code => ['-NoProfile', '-NonInteractive', '-Command',
  `$ErrorActionPreference='Stop'; ${code.join('; ')} | ConvertTo-Json -Compress -Depth 5`]
const psOptions = { timeout: 30000, windowsHide: true, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }
export const ps = code => JSON.parse(run('powershell.exe', psArgs(code), psOptions))

// Keep the legacy cache bypass for other modes and the opening/closing checks.
let sample = 0
export async function desktop(monitored = false) {
  const d = monitored ? await sampleDesktopAsync(runProbe)
    : (await import(`../../harness/desktop.mjs?read=${++sample}`)).desktopState()
  checkDesktop(d)
  return d
}

function processQuery() {
  return [
    `$all=@(Get-CimInstance Win32_Process -Filter "Name='dsh-cua-windows.exe' OR Name='DeepSeek Harness.exe' OR Name='dsh-cua-fixture.exe' OR Name='dsh-cua-fixture03.exe' OR Name='node.exe'")`,
    '$helpers=@($all | Where-Object Name -eq dsh-cua-windows.exe | ForEach-Object { @{path=$_.ExecutablePath;pid=$_.ProcessId;start=[string]$_.CreationDate.Ticks;server=($_.CommandLine -like "*--shared-server*")} })',
    ` $hosts=@($all | Where-Object Name -eq 'DeepSeek Harness.exe' | ForEach-Object {
      $matchPatch = $env:DSH_CUA_PATCH -and $_.CommandLine -match ('\\s--patch\\s+"?' + [regex]::Escape($env:DSH_CUA_PATCH) + '"?$')
      @{path=$_.ExecutablePath;pid=$_.ProcessId;parent=$_.ParentProcessId;start=[string]$_.CreationDate.Ticks;
        profile=($_.CommandLine -like '*--profile cua-mcp*');patch=($_.CommandLine -like '*--patch*');patchMatched=$matchPatch}
    })`,
    '$fixtures=@($all | Where-Object { $_.Name -eq "dsh-cua-fixture.exe" -or $_.Name -eq "dsh-cua-fixture03.exe" } | Select-Object ProcessId,ExecutablePath)',
    `$foreign=@($all | Where-Object { $_.Name -eq 'node.exe' -and $_.ProcessId -ne ${process.pid} } | Select-Object -ExpandProperty ProcessId)`,
    '@{helpers=$helpers;hosts=$hosts;fixtures=$fixtures;foreign=$foreign}',
  ]
}

// The session matcher needs a synchronous snapshot at authorization time.
export function processes() {
  return ps(processQuery())
}

function runProbe(exe, args, options) {
  return new Promise((resolve, reject) => {
    execFile(exe, args, options, (error, stdout) => error ? reject(error) : resolve(stdout))
  })
}

export async function sampleProvider(mode) {
  // Serial, not parallel: the desktop check must follow the process snapshot.
  // Both waits must leave the shell witness and recipient stdout readers running.
  const live = mode.shellWitness
    ? JSON.parse(await runProbe('powershell.exe', psArgs(processQuery()), psOptions))
    : processes()
  return { live, desktop: await desktop(mode.shellWitness) }
}
