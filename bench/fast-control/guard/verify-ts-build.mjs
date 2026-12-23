// 离线核验 TS 插件实际打包：复用既有 esbuild（git common dir 推导共享只读依赖，缺失时不联网安装）。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const worktree = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const gitCommon = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: worktree, encoding: 'utf8', windowsHide: true }).trim()
const gitDir = path.resolve(gitCommon)
const sharedRoot = path.basename(gitDir) === '.git' ? path.dirname(gitDir) : path.resolve(gitDir, '..')
const bases = [...(process.env.T05_ESBUILD_BASE ? [process.env.T05_ESBUILD_BASE] : []), path.join(worktree, 'package.json'), path.join(sharedRoot, 'package.json')]
let esbuild = null
for (const b of bases) { try { esbuild = createRequire(b)('esbuild'); break } catch {} }
if (!esbuild) { console.error('找不到既有 esbuild；可设置 T05_ESBUILD_BASE。拒绝联网安装。'); process.exit(2) }

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't05-ts-build-'))
try {
  const outfile = path.join(dir, 'windows.js')
  const res = await esbuild.build({
    entryPoints: [path.join(worktree, 'upstream/computer-use/cua-windows/src/index.ts')],
    outfile, bundle: true, platform: 'node', format: 'esm', target: 'node22', sourcemap: false,
    external: ['@deepseek-ai/*', 'zod'],
    tsconfigRaw: { compilerOptions: { target: 'es2024', useDefineForClassFields: true, verbatimModuleSyntax: false } },
    logLevel: 'warning',
  })
  const text = fs.readFileSync(outfile, 'utf8')
  const check = spawnSync(process.execPath, ['--check', outfile], { encoding: 'utf8' })
  const summary = {
    tsBuildOk: check.status === 0 && res.warnings.length === 0,
    bytes: Buffer.byteLength(text), warnings: res.warnings.length, syntaxExit: check.status,
    guardBundled: text.includes('GUARD05_RESULT='),
    productionHardDisableBundled: text.includes('productionFastGuardInstallOptions'),
    productionBridgeExcluded: !text.includes('installBatchGuardBridge'),
  }
  console.log(JSON.stringify(summary))
  process.exitCode = summary.tsBuildOk && summary.guardBundled && summary.productionHardDisableBundled && summary.productionBridgeExcluded ? 0 : 1
} finally {
  fs.rmSync(dir, { recursive: true, force: true })
}
