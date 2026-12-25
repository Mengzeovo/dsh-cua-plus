import assert from 'node:assert/strict'
import { test } from 'node:test'
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

const dir = import.meta.dirname
const csPath = join(dir, 'Fixture03.cs')
const csc = 'C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe'

for (const kind of ['03', '05', 'focus', 'prepared']) test('Fixture03.cs 离线编译，不启动窗口：' + kind, (t) => {
  const guard05 = kind !== '03'
  if (!existsSync(csc)) { t.skip('本机无 .NET Framework csc.exe，留待客户机编译'); return }
  const tmp = join(dir, '.tmp-csc-' + process.pid)
  try {
    mkdirSync(tmp, { recursive: true })
    const r = spawnSync(csc, [
      ...(guard05 ? ['/define:GUARD05_FIXTURE'] : []),
      ...(['focus', 'prepared'].includes(kind) ? ['/define:FOCUS_FIXTURE'] : []),
      ...(kind === 'prepared' ? ['/define:PREPARED_A'] : []),
      '/nologo', '/target:library', '/codepage:65001', '/platform:anycpu',
      '/out:' + join(tmp, 'Fixture03.dll'),
      '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll',
      csPath,
    ], { encoding: 'utf8', timeout: 60000, windowsHide: true })
    assert.equal(r.status, 0, r.stdout + '\n' + r.stderr)
    const dll = readFileSync(join(tmp, 'Fixture03.dll'))
    assert.equal(dll.includes(Buffer.from('buttonHwnd', 'utf16le')), ['focus', 'prepared'].includes(kind))
    assert.equal(dll.includes(Buffer.from('prepareHwnd', 'utf16le')), kind === 'prepared')
    for (const api of ['GetStartupInfoW', 'GetShellWindow', 'GetActiveWindow', 'GetFocus', 'IsWindowVisible', 'IsIconic']) {
      assert.equal(dll.includes(Buffer.from(api)), guard05, '05-only import: ' + api)
    }
    for (const field of ['beforeCreateHwnd', 'beforeCreatePid', 'showCommand', 'visibleStyle', 'threadActiveHwnd', 'threadFocusHwnd', 'shellDesktop']) {
      assert.equal(dll.includes(Buffer.from(field, 'utf16le')), guard05, '05-only evidence: ' + field)
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('05 靶子记录前台进程归属，不抓取其他窗口标题或主动切换', () => {
  const src = readFileSync(csPath, 'utf8')
  for (const marker of ['GetWindowThreadProcessId', 'foregroundPid', 'foregroundProcess', 'ShowWithoutActivation']) assert.ok(src.includes(marker), marker)
  assert.doesNotMatch(src, /GetWindowText|MainWindowTitle|SetActiveWindow|BringWindowToTop|AttachThreadInput|AllowSetForegroundWindow|SystemParametersInfo|SetFocus\(|ShowWindow\(/)
})

test('Fixture03 靶子源码含 A/B/归属模态/无关弹窗/重建/延迟控件与哈希脱敏回执，且无系统输入注入', () => {
  const src = readFileSync(csPath, 'utf8')
  for (const name of ['textA', 'buttonA', 'scrollA', 'textB', 'submitB', 'openDialog', 'openUnrelated', 'rebuildB', 'showDelayed', 'lateB', 'dialogText']) {
    assert.ok(src.includes('"' + name + '"'), '缺少控件标识 ' + name)
  }
  for (const marker of ['ShowDialog(', 'GW_OWNER', 'SHA256', '0x0102', '0x0201', '0x020A', 'GetForegroundWindow', 'ownerHwnd', 'valueHash']) {
    assert.ok(src.includes(marker), '缺少关键机制 ' + marker)
  }
  for (const banned of ['SendInput', 'mouse_event', 'keybd_event', 'SetCursorPos', 'Clipboard', 'SetForegroundWindow']) {
    assert.ok(!src.includes(banned), '靶子禁止包含系统输入/剪贴板/抢前台 API: ' + banned)
  }
})
