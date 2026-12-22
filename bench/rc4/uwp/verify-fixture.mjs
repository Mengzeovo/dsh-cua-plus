// Offline verification only, never open or install a package.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'

const [id] = process.argv.slice(2)
assert.match(id, /^rc4-[0-9a-f]{8}-[0-9a-f]{4}$/)
const base = join(import.meta.dirname, '.native', id)
const root = join(base, 'uwp')
const manifest = readFileSync(join(root, 'AppxManifest.xml'), 'utf8')
assert.ok(manifest.includes(`Name="Dsh.Cua.Uwp.${id}"`))
assert.ok(manifest.includes(`DisplayName="UWP ${id}"`))
assert.equal(manifest.match(/<Application /g)?.length, 1)
assert.match(manifest, /Id="App" Executable="UwpFixture.exe" EntryPoint="UwpFixture.App"/)
assert.doesNotMatch(manifest, /Capability|Extension |runFullTrust|internetClient/i)
assert.ok(!existsSync(join(root, 'AppxSignature.p7x')))
const exe = readFileSync(join(root, 'UwpFixture.exe'))
const pe = exe.readUInt32LE(0x3c)
assert.equal(exe.readUInt16LE(pe + 4), 0x8664, 'x64')
assert.equal(exe.readUInt16LE(pe + 24 + 68), 2, 'Windows GUI')
assert.ok(exe.readUInt16LE(pe + 24 + 70) & 0x1000, 'AppContainer')
for (const file of ['uwp/UwpFixture.exe', 'uwp/AppxManifest.xml', 'UwpFixture.appx']) {
  console.log(file, createHash('sha256').update(readFileSync(join(base, file))).digest('hex'))
}
