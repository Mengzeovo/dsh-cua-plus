import assert from 'node:assert/strict'
import { copyFileSync, lstatSync, mkdirSync, readFileSync, realpathSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createHash } from 'node:crypto'
import { helper, winBin } from '../../../rc4/host/guard.mjs'
import { linkTools, payload as plusPayload } from '../../../rc4/host/plus.mjs'
import { DSH_ASAR_SHA256 } from './plan.mjs'

export const HELPER_CONFIG_SHA256 = '0ccac3815cd0cf1e22e4ddd6fb634c6866d7aa7a02a136e1f0b035b4fb0740ff'

export const DESKTOP_SHA256 = 'f651678719f4edae0818f335a720086628ffc20bbde6104aded83e040baf5f3c'
const RC1_NATIVE_SHA256 = '5c617cbbe2aadbbaddc24a60fb2d65a7d7378de0622da81dbfb8e2cd96a1515a'
export const NATIVE_SHA256 = RC1_NATIVE_SHA256

// Reviewed per binary, not by version. The rc.1 invoke branch records the target but returns only dispatched.
const stockInvokeResults = new Map([[RC1_NATIVE_SHA256, 'dispatch-only']])

export function checkStockInvoke(nativeSha256) {
  const shape = stockInvokeResults.get(nativeSha256)
  if (shape === 'dispatch-only') throw new Error('STOCK_INVOKE_FOREGROUND_UNSAMPLED')
  if (shape !== 'foreground-sampled') throw new Error('STOCK_INVOKE_FOREGROUND_UNVERIFIED')
}

export const sha256File = path => createHash('sha256').update(readFileSync(path)).digest('hex')

// Exact runtime whitelist from the proven verify031 packer (never config, logs, or arbitrary directories).
export function listRuntimeFiles(runtimeDir, { readdir = p => readdirSync(p) } = {}) {
  const native = readdir(join(runtimeDir, ...winBin.split('/'))).filter(f => f.endsWith('.dll')).sort().map(f => winBin + '/' + f)
  const sharp = 'resources/app.asar.unpacked/dsh/node_modules/@img/sharp-win32-x64/lib'
  const sharpFiles = readdir(join(runtimeDir, ...sharp.split('/'))).filter(f => /\.(node|dll)$/.test(f)).sort().map(f => sharp + '/' + f)
  const modules = 'resources/app.asar.unpacked/dsh/node_modules'
  const files = ['DeepSeek Harness.exe', 'icudtl.dat', 'ffmpeg.dll', 'snapshot_blob.bin', 'v8_context_snapshot.bin',
    'resources/app.asar', helper, helper + '.config', ...native,
    ...['@deepseek-ai/dsh-session-log-export/node_modules/fflate',
      '@deepseek-ai/libreoffice-kit', '@deepseek-ai/libreoffice-kit-win32-x64', '@swc/helpers', 'base64-js',
      'brotli', 'clone', 'dfa', 'fast-deep-equal', 'fflate', 'fontkit', 'pako', 'restructure', 'saxes', 'tiny-inflate',
      'unicode-properties', 'unicode-trie', 'xmlchars'].map(name => modules + '/' + name + '/package.json'),
    ...['node-addon-require-builtin-win32-x64-msvc/prebuilt/win32-x64-msvc-napi-v9.node',
      'fast-deep-equal/index.js', 'fast-deep-equal/es6/index.js',
      'koffi/package.json', 'koffi/index.js', 'koffi/index.cjs', 'koffi/src/koffi/src/static.js', 'koffi/src/koffi/src/static.cjs',
      'koffi/src/koffi/index.js', 'koffi/src/koffi/index.cjs', 'koffi/src/koffi/indirect.cjs', 'koffi/src/koffi/indirect.js',
      '@koromix/koffi-win32-x64/index.js', '@koromix/koffi-win32-x64/package.json',
      '@koromix/koffi-win32-x64/win32_x64/koffi.node'].map(f => modules + '/' + f),
    ...sharpFiles, ...Object.keys(linkTools)]
  assert.equal(new Set(files).size, files.length, 'duplicate runtime whitelist entry')
  return files
}

export function verifyRuntimeSource(runtimeDir, { sha = sha256File, lstat = lstatSync, realpath = realpathSync } = {}) {
  const dir = realpath(runtimeDir)
  assert.ok(lstat(dir).isDirectory(), 'runtimeDir must be an existing directory')
  const exePath = join(dir, 'DeepSeek Harness.exe'), asarPath = join(dir, 'resources/app.asar'), cfgPath = join(dir, helper + '.config')
  assert.ok(lstat(exePath).isFile(), 'DeepSeek Harness.exe missing')
  assert.ok(lstat(asarPath).isFile(), 'resources/app.asar missing')
  assert.ok(lstat(cfgPath).isFile(), 'helper .exe.config missing')
  const appAsar = sha(asarPath)
  assert.equal(appAsar, DSH_ASAR_SHA256, 'app.asar sha mismatch: expected pinned 0.4.0-rc.1 asar hash')
  const helperConfig = sha(cfgPath)
  assert.equal(helperConfig, HELPER_CONFIG_SHA256, 'helper .exe.config hash mismatch')
  const electronExe = sha(exePath)
  assert.equal(electronExe, DESKTOP_SHA256, 'desktop fingerprint mismatch')
  for (const [rel, expected] of Object.entries({ [helper]: NATIVE_SHA256, ...linkTools })) {
    const file = join(dir, rel)
    assert.ok(lstat(file).isFile(), 'missing runtime component: ' + rel)
    assert.equal(sha(file), expected, 'runtime fingerprint mismatch: ' + rel)
  }
  return { runtimeDir: dir, appAsar, electronExe, helperConfig, nativeSha256: NATIVE_SHA256 }
}

function normWin(p) { return p.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase() }

export function copyRuntimeToRoot({ runtimeDir, root, sha = sha256File, lstat = lstatSync, realpath = realpathSync }) {
  const source = verifyRuntimeSource(runtimeDir, { sha, lstat, realpath })
  const nSrc = normWin(source.runtimeDir), nRoot = normWin(root)
  assert.ok(nSrc !== nRoot && !nRoot.startsWith(nSrc + '\\') && !nSrc.startsWith(nRoot + '\\'),
    'isolated root must not overlap the read-only side-by-side runtime directory')
  const files = listRuntimeFiles(source.runtimeDir)
  for (const rel of files) {
    const dst = join(root, ...rel.split('/'))
    mkdirSync(dirname(dst), { recursive: true })
    copyFileSync(join(source.runtimeDir, ...rel.split('/')), dst)
  }
  assert.equal(sha(join(root, 'resources/app.asar')), DSH_ASAR_SHA256, 'materialized app.asar hash mismatch')
  assert.equal(sha(join(root, helper + '.config')), HELPER_CONFIG_SHA256)
  assert.equal(sha(join(root, 'DeepSeek Harness.exe')), source.electronExe)
  const after = verifyRuntimeSource(source.runtimeDir, { sha, lstat, realpath })
  assert.deepEqual(after, source, 'side-by-side source was modified during copy')
  return { runtimeDir: source.runtimeDir, root, filesCopied: files.length, appAsar: after.appAsar, electronExe: after.electronExe }
}

export function assemblePlusFromBuild({ buildDir, destDir, payloadFiles = plusPayload }) {
  for (const rel of payloadFiles) {
    const src = join(buildDir, ...rel.split('/'))
    assert.ok(lstatSync(src).isFile(), 'missing payload file: ' + rel)
    const dst = join(destDir, ...rel.split('/'))
    mkdirSync(dirname(dst), { recursive: true })
    copyFileSync(src, dst)
  }
  return { files: [...payloadFiles], count: payloadFiles.length }
}
