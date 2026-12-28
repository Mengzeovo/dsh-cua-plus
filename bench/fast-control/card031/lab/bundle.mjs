import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { exportMain, BASE } from '../driver/archive.mjs'
import { helper } from '../../../rc4/host/guard.mjs'
import { payload as plusPayload } from '../../../rc4/host/plus.mjs'
import { verifyRuntimeSource, copyRuntimeToRoot, assemblePlusFromBuild } from './runtime.mjs'
import { RC4_ASAR_SHA256 } from './plan.mjs'

export const sha256Bytes = b => createHash('sha256').update(b).digest('hex')
export const sha256File = p => sha256Bytes(readFileSync(p))

// Pure local read-only gate: MUST pass before any transport or VM contact.
export function preflightLocal({ runtimeDir, plusDir, revision, sha = sha256File }) {
  assert.match(String(revision ?? ''), /^[0-9a-f]{40}$/, 'PREFLIGHT_REVISION_40HEX')
  assert.equal(typeof runtimeDir, 'string', 'PREFLIGHT_EXPLICIT_RUNTIME_DIR_REQUIRED')
  assert.ok(runtimeDir.trim().length > 0, 'PREFLIGHT_EXPLICIT_RUNTIME_DIR_REQUIRED')
  const rt = verifyRuntimeSource(runtimeDir, { sha })
  assert.equal(rt.appAsar, RC4_ASAR_SHA256, 'PREFLIGHT_ASAR_NOT_RC4')
  assert.ok(typeof plusDir === 'string' && plusDir.length > 0, 'PREFLIGHT_PLUS_DIR_REQUIRED')
  const missing = plusPayload.filter(rel => !existsSync(join(plusDir, ...rel.split('/'))))
  assert.deepEqual(missing, [], 'PREFLIGHT_PLUS_PAYLOAD_INCOMPLETE')
  return { revision, runtimeDir: rt.runtimeDir, appAsar: rt.appAsar, electronExe: rt.electronExe, helperConfig: rt.helperConfig, plusCount: plusPayload.length }
}

export function compileCard031({ repo, outExe, csc = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe', exec = execFileSync }) {
  const src = join(repo, 'bench/fast-control/card031/target/Card031.cs')
  assert.ok(existsSync(src), 'Card031.cs missing')
  mkdirSync(dirname(outExe), { recursive: true })
  exec(csc, ['/nologo', '/target:winexe', '/codepage:65001',
    '/reference:System.Windows.Forms.dll', '/reference:System.Drawing.dll', '/reference:System.Web.Extensions.dll',
    '/out:' + outExe, src], { encoding: 'utf8', timeout: 60000, windowsHide: true })
  assert.ok(existsSync(outExe), 'Card031 compile produced no exe')
  return sha256File(outExe)
}

function listFilesRel(dir, base = dir) {
  const out = []
  for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = join(dir, e.name)
    assert.ok(!e.isSymbolicLink(), 'refuse symlink in bundle: ' + full)
    if (e.isDirectory()) out.push(...listFilesRel(full, base))
    else if (e.isFile()) out.push(full.slice(base.length + 1).replaceAll('\\', '/'))
  }
  return out.sort()
}

// Formal source archive: ONLY exportMain(revision) (reviewed final HEAD commit), never BASE+overlay.
export function stageBundle({ repo, destDir, runtimeDir, plusDir, revision, targetExe, exportImpl = exportMain, exec = execFileSync, preflightImpl = preflightLocal, copyRuntimeImpl = copyRuntimeToRoot }) {
  const pre = preflightImpl({ runtimeDir, plusDir, revision })
  const mainRepo = realpathSync(repo)
  assert.ok(!existsSync(destDir), 'BUNDLE_DEST_EXISTS: ' + destDir)
  mkdirSync(destDir, { recursive: true })
  const exported = exportImpl(revision)
  assert.equal(exported.revision, revision, 'EXPORT_REVISION_MISMATCH')
  assert.equal(exported.base, BASE, 'EXPORT_BASE_MISMATCH')
  const expManifest = JSON.parse(readFileSync(join(exported.output, 'manifest.json'), 'utf8'))
  assert.equal(expManifest.revision, revision, 'EXPORT_REVISION_MISMATCH')
  copyFileSync(join(exported.output, 'source.tar'), join(destDir, 'source.tar'))
  copyFileSync(join(exported.output, 'manifest.json'), join(destDir, 'manifest.json'))
  assert.equal(sha256File(join(destDir, 'source.tar')), expManifest.archive, 'SOURCE_TAR_SHA_MISMATCH')
  if (exported.output && existsSync(exported.output)) rmSync(exported.output, { recursive: true, force: true })

  // Runtime materialized from verified side-by-side rc.4 into bundle/runtime (never touching source).
  const rtRoot = join(destDir, 'runtime')
  const copied = copyRuntimeImpl({ runtimeDir, root: rtRoot })
  const runtimeFiles = {}
  for (const rel of listFilesRel(rtRoot)) runtimeFiles[rel] = sha256File(join(rtRoot, ...rel.split('/')))
  assert.equal(runtimeFiles['resources/app.asar'], pre.appAsar, 'MATERIALIZED_ASAR_MISMATCH')
  assert.equal(Object.keys(runtimeFiles).length, copied.filesCopied)
  writeFileSync(join(destDir, 'runtime-manifest.json'), JSON.stringify(runtimeFiles, null, 2) + '\n')

  const plusInfo = assemblePlusFromBuild({ buildDir: plusDir, destDir: join(destDir, 'plus') })
  const targetPath = join(destDir, 'Card031.exe')
  const targetSha = targetExe ? (copyFileSync(targetExe, targetPath), sha256File(targetPath)) : compileCard031({ repo: mainRepo, outExe: targetPath, exec })
  const summary = {
    schema: 'card031-lab-bundle/1', revision, base: BASE,
    sourceArchive: expManifest.archive, targetSha256: targetSha,
    appAsarSha256: pre.appAsar, electronExeSha256: copied.electronExe, helperConfigSha256: pre.helperConfig,
    runtimeFileCount: Object.keys(runtimeFiles).length, plusFileCount: plusInfo.count,
    runtimeDir: copied.runtimeDir, sideBySideSourceUnchanged: true,
  }
  writeFileSync(join(destDir, 'bundle-manifest.json'), JSON.stringify(summary, null, 2) + '\n')
  return summary
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [destDir, runtimeDir, plusDir, revision, targetExe] = process.argv.slice(2)
  console.log(JSON.stringify(stageBundle({ repo: process.cwd(), destDir, runtimeDir, plusDir, revision, targetExe }), null, 2))
}
