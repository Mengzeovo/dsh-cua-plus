// Only the disposable, locked Git export is modified. Never pass a runtime fault switch.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, copyFileSync, constants } from 'node:fs'
import { join } from 'node:path'

export const adapter = 'bench/rc4/dispatch/Boundary.cs'
export const entry = 'upstream/computer-use/cua-windows/native/entry/'
const partial = 'bench/rc4/dispatch/PartialBoundary.cs'
export const matrix = { entry, adapter: partial, instrument: cwd => inject(cwd, partial) }
export const instrument = cwd => inject(cwd, adapter)
function inject(cwd, sourcePath) {
  copyFileSync(join(cwd, sourcePath), join(cwd, entry, 'Boundary.cs'), constants.COPYFILE_EXCL)
  for (const [name, from, to, count] of [
    ['Input.cs', 'Win32.PostMessage(', 'Boundary.Post(', 3],
    ['NativeServer.cs', 'executor.Execute(request,', 'executor.Measure(request,', 1],
  ]) {
    const file = join(cwd, entry, name)
    const source = readFileSync(file, 'utf8')
    assert.equal(source.split(from).length, 1 + count, name)
    writeFileSync(file, source.replaceAll(from, to))
  }
}
