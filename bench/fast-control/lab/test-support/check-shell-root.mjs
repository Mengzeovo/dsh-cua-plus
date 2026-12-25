// Load only the net48 assembly's directory predicate. No helper entry point or window calls.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { offlineEnv } from '../../../rc4/host/plus.mjs'

export function checkShellRoot(exe) {
  const id = 'rc4-00112233-aabb'
  const root = join(process.env.LOCALAPPDATA, id)
  const script = [
    "$ErrorActionPreference = 'Stop'",
    '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
    "$a = [Reflection.Assembly]::LoadFrom($env:TEST_HELPER)",
    "$method = $a.GetType('DeepSeek.Cua.Windows.ShellButton', $true).GetMethod('TrialRoot', [Reflection.BindingFlags]'NonPublic,Static')",
    "$bin = Join-Path $env:TEST_ROOT 'plus/native/bin/win-x64/'",
    'function Check($path, $expect) {',
    '  try { $actual = $method.Invoke($null, @([IO.DirectoryInfo]$path)) }',
    '  catch {',
    "    if ($expect -or $_.Exception.GetBaseException().GetType().Name -ne 'NativeFailure') { throw }",
    '    return',
    '  }',
    "  if (!$expect -or $actual -ne $env:TEST_ROOT) { throw 'unexpected shell directory binding' }",
    '}',
    'Check $bin $true',
    "Check (Join-Path $env:TEST_ROOT 'plus/other/bin/win-x64') $false",
    "Check ($bin.Replace('00112233', '00112234')) $false",
    "$env:LOCALAPPDATA = Join-Path $env:USERPROFILE 'wrong'",
    'Check $bin $false',
    "$env:LOCALAPPDATA = Join-Path $env:USERPROFILE 'local'",
    "$env:USERPROFILE = Join-Path $env:USERPROFILE 'wrong'",
    'Check $bin $false',
    "$alias = Join-Path $env:TEST_ROOT 'home/AppData/Local/rc4-00112233-aabb'",
    "$env:USERPROFILE = Join-Path $alias 'home'",
    "$env:LOCALAPPDATA = Join-Path $env:USERPROFILE 'local'",
    "Check (Join-Path $alias 'plus/native/bin/win-x64') $false",
  ].join('\n')
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    windowsHide: true, encoding: 'utf8', timeout: 15000,
    env: { ...process.env, ...offlineEnv(join(root, 'home')), TEST_HELPER: exe, TEST_ROOT: root },
  })
  assert.equal(r.status, 0, r.error?.message || r.stderr || 'net48 shell path rejected')
}
