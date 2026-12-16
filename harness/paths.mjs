// 本机路径与可覆盖的环境变量。
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const root = join(dirname(fileURLToPath(import.meta.url)), '..')
export const tmp = join(root, 'tmp')
/**
 * cua-mcp 使用的独立 Harness home，不碰 ~/.dsh。
 * 放在 %LOCALAPPDATA% 下：放在 D:\\0-CodeVault 里时，cua-mcp 默认的 workspace-write 沙箱给工作目录授权失败（SetNamedSecurityInfoW 拒绝访问）。
 */
export const dshHome = process.env.DSH_CUA_HOME ?? join(process.env.LOCALAPPDATA ?? join(root, '.dsh-home'), 'dsh-cua', 'home')
const install = process.env.DSH_INSTALL_ROOT ?? 'E:\\DeepseekHarness'
/** dsh.cmd 实际执行的是 Electron 以 Node 模式运行 dsh-desktop-host 的 cli.js。 */
export const dshExe = process.env.DSH_EXE ?? join(install, 'DeepSeek Harness.exe')
export const dshCli = process.env.DSH_CLI_JS ?? join(install, 'resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js')

const candidates = {
  edge: ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'],
  chrome: ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', join(process.env.LOCALAPPDATA ?? '', 'Google', 'Chrome', 'Application', 'chrome.exe')],
}

/** @param {'edge'|'chrome'} name */
export function browserPath(name) {
  const hit = (candidates[name] ?? []).find(p => existsSync(p))
  if (!hit) throw new Error(`找不到浏览器：${name}`)
  return hit
}
