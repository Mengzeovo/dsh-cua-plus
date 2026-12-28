import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { preflightLocal, stageBundle, compileCard031, sha256File, sha256Bytes } from './bundle.mjs'
const sha256BytesLocal = s => sha256Bytes(Buffer.from(s))
import { BASE } from '../driver/archive.mjs'
import { payload as plusPayload } from '../../../rc4/host/plus.mjs'
import { helper } from '../../../rc4/host/guard.mjs'
import { DSH_ASAR_SHA256 } from './plan.mjs'

const REV = 'a'.repeat(40)
function fakeTree() {
  const dir = mkdtempSync(join(tmpdir(), 'c031-bun-'))
  const runtimeDir = join(dir, 'rt')
  for (const f of ['DeepSeek Harness.exe', 'resources/app.asar', helper + '.config']) {
    mkdirSync(dirname(join(runtimeDir, f)), { recursive: true })
    writeFileSync(join(runtimeDir, f), 'fake')
  }
  const plusDir = join(dir, 'plus-src')
  for (const rel of plusPayload) { mkdirSync(dirname(join(plusDir, rel)), { recursive: true }); writeFileSync(join(plusDir, rel), 'p:' + rel) }
  return { dir, runtimeDir, plusDir, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

test('preflightLocal rejects missing or non-0.4.0-rc.1 runtimeDir locally', () => {
  const t = fakeTree()
  try {
    assert.throws(() => preflightLocal({ runtimeDir: undefined, plusDir: t.plusDir, revision: REV }), /EXPLICIT_RUNTIME_DIR/)
    assert.throws(() => preflightLocal({ runtimeDir: '', plusDir: t.plusDir, revision: REV }), /EXPLICIT_RUNTIME_DIR/)
    assert.throws(() => preflightLocal({ runtimeDir: t.runtimeDir, plusDir: t.plusDir, revision: REV }), /app\.asar sha mismatch/)
    assert.equal(DSH_ASAR_SHA256, 'b641e38981f3dd26b1bc872d364df14f9958c06f31cde0dd9c8165cdb5108b29')
  } finally { t.cleanup() }
})


test('stageBundle uses exportMain(revision) manifest only, verifies tar hash, assembles target+plus+manifest', () => {
  const t = fakeTree()
  try {
    const destDir = join(t.dir, 'bundle')
    const fakeExport = revision => {
      assert.equal(revision, REV)
      const out = mkdtempSync(join(tmpdir(), 'exp-'))
      const tarData = Buffer.from('fake source.tar content for ' + revision)
      writeFileSync(join(out, 'source.tar'), tarData)
      const archive = sha256File(join(out, 'source.tar'))
      writeFileSync(join(out, 'manifest.json'), JSON.stringify({ revision, base: BASE, archive }))
      return { output: out, revision, base: BASE, archive }
    }
    const fakeAsarSha = sha256BytesLocal('fake-asar')
    const copyRuntimeImpl = ({ root }) => {
      mkdirSync(join(root, 'resources'), { recursive: true })
      writeFileSync(join(root, 'resources/app.asar'), 'fake-asar')
      return { runtimeDir: t.runtimeDir, root, filesCopied: 1, appAsar: fakeAsarSha, electronExe: '3'.repeat(64) }
    }
    const preflightImpl = () => ({ helperConfig: '4'.repeat(64), appAsar: fakeAsarSha })
    const buildImpl = ({src}) => {
      mkdirSync(join(src, 'bench/fast-control/card031/lab'), { recursive: true })
      writeFileSync(join(src, 'bench/fast-control/card031/lab/guest-runner.ps1'), 'runner')
      for (const rel of plusPayload) { mkdirSync(dirname(join(src, rel)), { recursive: true }); writeFileSync(join(src, rel), 'sealed:' + rel) }
      writeFileSync(join(src, 'Card031.exe'), 'fixture')
    }
    const summary = stageBundle({ repo: t.dir, destDir, buildImpl, runtimeDir: t.runtimeDir, plusDir: t.plusDir, revision: REV, exportImpl: fakeExport, preflightImpl, copyRuntimeImpl })
    assert.equal(summary.revision, REV)
    assert.equal(summary.base, BASE)
    assert.equal(readFileSync(join(destDir, 'guest-runner.ps1'), 'utf8'), 'runner')
    assert.equal(readFileSync(join(destDir, 'plus/lib/windows.js'), 'utf8'), 'sealed:lib/windows.js')
    assert.equal(summary.plusFiles['lib/windows.js'], sha256File(join(destDir,'plus/lib/windows.js')))
    assert.equal(sha256File(join(destDir, 'source.tar')), summary.sourceArchive)
    assert.ok(existsSync(join(destDir, 'manifest.json')))
    assert.ok(existsSync(join(destDir, 'bundle-manifest.json')))
    assert.ok(existsSync(join(destDir, 'runtime-manifest.json')))
    for (const rel of plusPayload) assert.ok(existsSync(join(destDir, 'plus', rel)))
    assert.equal(summary.plusFileCount, plusPayload.length)

    assert.throws(() => stageBundle({ repo: t.dir, destDir: join(t.dir, 'b2'), runtimeDir: t.runtimeDir, plusDir: t.plusDir, revision: REV, preflightImpl, copyRuntimeImpl,
      exportImpl: r => { const e = fakeExport(r); const m = JSON.parse(readFileSync(join(e.output, 'manifest.json'), 'utf8')); m.revision = 'b'.repeat(40); writeFileSync(join(e.output, 'manifest.json'), JSON.stringify(m)); return e } }), /EXPORT_REVISION_MISMATCH/)
  } finally { t.cleanup() }
})

test('stageBundle default exportMain refuses dirty or non-HEAD revision (no BASE+overlay fallback)', () => {
  // Real exportMain requires HEAD===revision; REV is not HEAD so it must fail before writing any source.tar into destDir.
  const t = fakeTree()
  try {
    const preflightImpl = () => ({ helperConfig: '4'.repeat(64) })
    assert.throws(() => stageBundle({ repo: t.dir, destDir: join(t.dir, 'real-exp'), runtimeDir: t.runtimeDir, plusDir: t.plusDir, revision: REV, preflightImpl }))
  } finally { t.cleanup() }
})

test('compileCard031 compiles real Card031.cs with Framework64 csc.exe', () => {
  const repo = process.cwd()
  const csc = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe'
  if (!existsSync(csc)) return
  const dir = mkdtempSync(join(tmpdir(), 'c031-csc-'))
  try {
    const outExe = join(dir, 'Card031.exe')
    const sha = compileCard031({ repo, outExe })
    assert.match(sha, /^[0-9a-f]{64}$/)
    assert.equal(sha256File(outExe), sha)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
