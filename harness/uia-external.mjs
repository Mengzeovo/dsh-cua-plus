// 用另一个 UIA 客户端（Windows PowerShell + System.Windows.Automation）独立查看同一个窗口，
// 用来区分“页面内容不在树里”是 Chromium 的问题，还是 DSH 辅助程序这一侧的问题。
import { spawnSync } from 'node:child_process'

/**
 * 在窗口 hwnd 下找 AutomationId 等于 automationId 的元素。
 * @returns {{ found: boolean, document: boolean, ms: number, error?: string }}
 */
export function externalFind(hwnd, automationId) {
  const script = [
    'Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes',
    '$sw = [Diagnostics.Stopwatch]::StartNew()',
    `$root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]${Number(hwnd)})`,
    `$c = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::AutomationIdProperty, '${automationId}')`,
    '$hit = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $c)',
    '$dc = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Document)',
    '$doc = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $dc)',
    "'{0}|{1}|{2}' -f [bool]$hit, [bool]$doc, $sw.ElapsedMilliseconds",
  ].join('; ')
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', timeout: 60_000, windowsHide: true })
  const line = (r.stdout ?? '').trim().split(/\r?\n/).at(-1) ?? ''
  const [found, document, ms] = line.split('|')
  if (ms === undefined) return { found: false, document: false, ms: -1, error: ((r.stderr ?? '') + (r.error?.message ?? '')).slice(0, 300) }
  return { found: found === 'True', document: document === 'True', ms: Number(ms) }
}
