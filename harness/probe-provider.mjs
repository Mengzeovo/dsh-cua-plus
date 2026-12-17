// 确认当前 cua-mcp 实际用的是哪个辅助程序：连接后跑一次读能力，再列出正在运行的 dsh-cua-windows.exe 及其路径。
// 用法：$env:DSH_CUA_PATCH='<补丁>'; node harness/probe-provider.mjs
import { spawnSync } from 'node:child_process'
import { connectCua } from './dsh-mcp.mjs'

setTimeout(() => { console.log('WATCHDOG'); process.exit(2) }, 180_000).unref()
const cua = await connectCua({ allowApps: [] })
try {
  const out = await cua.run('inspect(JSON.stringify(await cua.getCapabilities()))', 'Capabilities')
  console.log('caps:', out.text.split('\n')[0].slice(0, 300))
} catch (e) { console.log('ERROR', e.message.slice(0, 1500)) }
const ps = spawnSync('powershell.exe', ['-NoProfile', '-Command', "Get-CimInstance Win32_Process -Filter \"Name='dsh-cua-windows.exe'\" | ForEach-Object { $_.ProcessId.ToString() + ' ' + $_.ExecutablePath }"], { encoding: 'utf8' })
console.log('helpers:\n' + ps.stdout.trim())
const err = cua.stderr()
if (/warn|error|skip/i.test(err)) console.log('server stderr (tail):\n' + err.split('\n').filter(l => /warn|error|skip/i.test(l)).slice(-12).join('\n'))
await cua.close().catch(() => {})
process.exit(0)
