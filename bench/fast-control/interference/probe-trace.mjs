// 一次性导出目录的原生入队 tap：仅插桩临时副本，仓库产品源码零改动。
import { copyFileSync, constants, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const INPUT_REL = 'upstream/computer-use/cua-windows/native/entry/Input.cs'
export const ENTRY_DIR_REL = 'upstream/computer-use/cua-windows/native/entry'
export const BOUNDARY_FILE = 'Boundary03.cs'
const FROM = 'Win32.PostMessage('
const TO = 'Boundary03.Post('

export function instrumentInputSource(source) {
  const count = source.split(FROM).length - 1
  if (count !== 3) throw new Error('插桩次数不符：预期 3 处 ' + FROM + '，实际 ' + count + '（拒绝重复插桩或未知版本）')
  return source.replaceAll(FROM, TO)
}

export function instrumentTraceExport(exportDir, boundarySourcePath = join(import.meta.dirname, 'Boundary03.cs')) {
  const inputPath = join(exportDir, INPUT_REL)
  const original = readFileSync(inputPath, 'utf8')
  const instrumented = instrumentInputSource(original)
  writeFileSync(inputPath, instrumented, 'utf8')
  copyFileSync(boundarySourcePath, join(exportDir, ENTRY_DIR_REL, BOUNDARY_FILE), constants.COPYFILE_EXCL)
  return { inputFile: INPUT_REL, replacements: 3, boundaryFile: ENTRY_DIR_REL + '/' + BOUNDARY_FILE }
}

// 读取某轮 helper 目录旁生成的 native-posts.jsonl（可能尚未生成则返回空数组）。
export function parseNativePostsJsonl(text) {
  return String(text).split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(line => {
    const e = JSON.parse(line)
    return { ...e, hwnd: e.recipient, recipientHwnd: e.recipient }
  })
}
