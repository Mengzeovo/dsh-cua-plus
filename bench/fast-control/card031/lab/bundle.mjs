import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { exportMain, BASE } from '../driver/archive.mjs'
import { payload as plusPayload } from '../../../rc4/host/plus.mjs'
import { verifyRuntimeSource, checkStockInvoke, copyRuntimeToRoot, assemblePlusFromBuild } from './runtime.mjs'
import { DSH_ASAR_SHA256 } from './plan.mjs'

export const sha256Bytes = b => createHash('sha256').update(b).digest('hex')
export const sha256File = p => sha256Bytes(readFileSync(p))

// Pure local read-only gate: MUST pass before any transport or VM contact.
export function preflightLocal({ runtimeDir, revision, sha = sha256File, requireStockInvoke = false }) {
  assert.match(String(revision ?? ''), /^[0-9a-f]{40}$/, 'PREFLIGHT_REVISION_40HEX')
  assert.equal(typeof runtimeDir, 'string', 'PREFLIGHT_EXPLICIT_RUNTIME_DIR_REQUIRED')
  assert.ok(runtimeDir.trim().length > 0, 'PREFLIGHT_EXPLICIT_RUNTIME_DIR_REQUIRED')
  const rt = verifyRuntimeSource(runtimeDir, { sha })
  assert.equal(rt.appAsar, DSH_ASAR_SHA256, 'PREFLIGHT_ASAR_NOT_PINNED')
  if (requireStockInvoke) checkStockInvoke(rt.nativeSha256)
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

// A fresh source tree below main inherits the local build tools, never a working tree file as payload.
export function buildArchived({ src, archive }) {
  mkdirSync(src)
  const env = { ...process.env, NuGetAudit: 'false', RestoreSources: join(process.env.USERPROFILE, '.nuget/packages'),
    DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE: 'true', npm_config_offline: 'true' }
  const opts = { cwd: src, windowsHide: true, timeout: 240000, env }
  execFileSync('tar.exe', ['-xf', archive], opts)
  execFileSync(process.execPath, ['scripts/build.mjs'], opts)
  compileCard031({ repo: src, outExe: join(src, 'Card031.exe') })
}

function exportSource(revision, destDir, exportImpl) {
  const exported = exportImpl(revision)
  try {
    assert.equal(exported.revision, revision, 'EXPORT_REVISION_MISMATCH')
    assert.equal(exported.base, BASE, 'EXPORT_BASE_MISMATCH')
    for (const file of ['source.tar', 'manifest.json']) copyFileSync(join(exported.output,file), join(destDir,file))
    const manifest = JSON.parse(readFileSync(join(destDir,'manifest.json'), 'utf8'))
    assert.equal(manifest.revision, revision, 'EXPORT_REVISION_MISMATCH')
    assert.equal(sha256File(join(destDir, 'source.tar')), manifest.archive, 'SOURCE_TAR_SHA_MISMATCH')
    return manifest
  } finally {
    // Only the two files and freshly-created directory returned by this export.
    for (const file of ['manifest.json','source.tar']) rmSync(join(exported.output,file), { force: true })
    rmdirSync(exported.output)
  }
}

export function stageBundle({ destDir, runtimeDir, revision, exportImpl = exportMain, buildImpl = buildArchived,
  preflightImpl = preflightLocal, copyRuntimeImpl = copyRuntimeToRoot }) {
  const pre = preflightImpl({ runtimeDir, revision })
  mkdirSync(destDir)
  const expManifest = exportSource(revision, destDir, exportImpl)
  const src = join(destDir, 'src')
  buildImpl({ src, archive: resolve(destDir,'source.tar') })
  const runner = 'guest-runner.ps1'
  copyFileSync(join(src, 'bench/fast-control/card031/lab', runner), join(destDir, runner))

  // Runtime materialized from verified side-by-side 0.4.0-rc.1 into bundle/runtime (never touching source).
  const rtRoot = join(destDir, 'runtime')
  const copied = copyRuntimeImpl({ runtimeDir, root: rtRoot })
  const runtimeFiles = {}
  for (const rel of listFilesRel(rtRoot)) runtimeFiles[rel] = sha256File(join(rtRoot, ...rel.split('/')))
  assert.equal(runtimeFiles['resources/app.asar'], pre.appAsar, 'MATERIALIZED_ASAR_MISMATCH')
  assert.equal(Object.keys(runtimeFiles).length, copied.filesCopied)
  writeFileSync(join(destDir, 'runtime-manifest.json'), JSON.stringify(runtimeFiles, null, 2) + '\n')

  const plusInfo = assemblePlusFromBuild({ buildDir: src, destDir: join(destDir, 'plus') })
  const targetPath = join(destDir, 'Card031.exe')
  copyFileSync(join(src, 'Card031.exe'), targetPath)
  const targetSha = sha256File(targetPath)
  const plusFiles = Object.fromEntries(plusInfo.files.map(rel => [rel, sha256File(join(destDir,'plus',rel))]))
  const summary = {
    schema: 'card031-lab-bundle/1', revision, base: BASE,
    sourceArchive: expManifest.archive, targetSha256: targetSha,
    appAsarSha256: pre.appAsar, electronExeSha256: copied.electronExe, helperConfigSha256: pre.helperConfig,
    plusFiles, runnerSha256: sha256File(join(destDir,runner)),
    runtimeFileCount: Object.keys(runtimeFiles).length, plusFileCount: plusInfo.count,
    runtimeDir: copied.runtimeDir, sideBySideSourceUnchanged: true,
  }
  writeFileSync(join(destDir, 'bundle-manifest.json'), JSON.stringify(summary, null, 2) + '\n')
  return summary
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [destDir, runtimeDir, revision] = process.argv.slice(2)
  console.log(JSON.stringify(stageBundle({ destDir, runtimeDir, revision }), null, 2))
}
