import { buildCombinedSource } from './native-components.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { instrumentInputSource, instrumentTraceExport, INPUT_REL, BOUNDARY_FILE } from './probe-trace.mjs'

const repoRoot = join(import.meta.dirname, '../../..')

test('instrumentInputSource 只把 3 处 Win32.PostMessage( 改为 Boundary03.Post(，其余字节不动', () => {
  const real = readFileSync(join(repoRoot, INPUT_REL), 'utf8')
  const out = instrumentInputSource(real)
  assert.equal(out.split('Boundary03.Post(').length - 1, 3)
  assert.equal(out.split('Win32.PostMessage(').length - 1, 0)
  assert.equal(out.replaceAll('Boundary03.Post(', 'Win32.PostMessage('), real)
  assert.throws(() => instrumentInputSource(out), /插桩次数不符/)
})

test('instrumentTraceExport 仅在传入的临时导出目录写入探针且不修改仓库源文件', () => {
  const real = readFileSync(join(repoRoot, INPUT_REL))
  const tmp = join(import.meta.dirname, '.tmp-probe-' + process.pid)
  try {
    const dst = join(tmp, INPUT_REL)
    mkdirSync(join(tmp, INPUT_REL.split('/').slice(0, -1).join('/')), { recursive: true })
    writeFileSync(dst, real)
    const r = instrumentTraceExport(tmp, join(import.meta.dirname, 'Boundary03.cs'))
    assert.equal(r.replacements, 3)
    assert.ok(existsSync(join(tmp, 'upstream/computer-use/cua-windows/native/entry', BOUNDARY_FILE)))
    assert.deepEqual(readFileSync(join(repoRoot, INPUT_REL)), real, '仓库真实 Input.cs 字节不得改变')
  } finally { rmSync(tmp, { recursive: true, force: true }) }
})
test('Boundary03.cs 可编译且每次 Post 只调一次原 PostMessage 并记录真实 posted 结果', () => {
  const tmp = join(import.meta.dirname, '.tmp-b03-' + process.pid)
  mkdirSync(tmp, { recursive: true })
  const psPath = join(tmp, 'b.ps1')
  try {
    const bsrc = readFileSync(join(import.meta.dirname, 'Boundary03.cs'), 'utf8')
    const stub = 'namespace DeepSeek.Cua.Windows { internal static class Win32 { internal static int Calls; internal static bool Next = true; internal static bool PostMessage(nint a, uint b, nuint c, nint d) { Calls++; return Next; } } internal static class DesktopActivity { internal static long GetTickCount64() => 12345; } }\npublic static class ProbeRun { public static string Go() { bool r1 = DeepSeek.Cua.Windows.Boundary03.Post((nint)77, (uint)0x102, (nuint)65, (nint)1); DeepSeek.Cua.Windows.Win32.Next = false; bool r2 = DeepSeek.Cua.Windows.Boundary03.Post((nint)77, (uint)0x102, (nuint)66, (nint)1); return r1 + "," + r2 + "," + DeepSeek.Cua.Windows.Win32.Calls; } }'
    const merged = buildCombinedSource([bsrc], stub)
    const script = [
      "$ErrorActionPreference = 'Stop'",
      "$WarningPreference = 'SilentlyContinue'",
      "$src = @'", merged, "'@",
      "Add-Type -TypeDefinition $src -IgnoreWarnings",
      "Set-Location -LiteralPath '" + tmp.replace(/'/g, '') + "'",
      "[Console]::Out.Write('RES=' + [ProbeRun]::Go())",
    ].join('\n')
    writeFileSync(psPath, script, 'utf8')
    const traceFile = join(tmp, 'native-posts.jsonl')
    const r = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', psPath], { encoding: 'utf8', timeout: 60000, windowsHide: true, env: { ...process.env, DSH_D3_POST_TRACE: traceFile } })
    assert.equal(r.status, 0, r.stderr)
    assert.ok(r.stdout.includes('RES=True,False,2'), r.stdout)
    const lines = readFileSync(traceFile, 'utf8').trim().split('\n').map(l => JSON.parse(l))
    assert.equal(lines.length, 2)
    assert.deepEqual(lines.map(x => [x.recipient, x.message, x.posted, x.tick]), [[77, 258, true, 12345], [77, 258, false, 12345]])
  } finally { rmSync(tmp, { recursive: true, force: true }) }
})