// 离线核验 TS 实际打包：正式表单须包含守卫桥、不得含试验任务/伪配置/服务；离线 harness 入口单独打包可编译。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { exportPlusInputs } from '../../rc4/host/plus.mjs'

const worktree = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const gitCommon = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: worktree, encoding: 'utf8', windowsHide: true }).trim()
const gitDir = path.resolve(gitCommon)
const sharedRoot = path.basename(gitDir) === '.git' ? path.dirname(gitDir) : path.resolve(gitDir, '..')
const bases = [...(process.env.T05_ESBUILD_BASE ? [process.env.T05_ESBUILD_BASE] : []), path.join(worktree, 'package.json'), path.join(sharedRoot, 'package.json')]
let esbuild = null
for (const b of bases) { try { esbuild = createRequire(b)('esbuild'); break } catch {} }
if (!esbuild) { console.error('找不到既有 esbuild；可设置 T05_ESBUILD_BASE。拒绝联网安装。'); process.exit(2) }

const FORBIDDEN_PROD_TOKENS = [
  'GUARD05_RESULT=', 'GUARD05_PREFLIGHT=', 'cuaFastGuard', 'fastGuardEnabled',
  'installFastControlGuard', 'productionFastGuardInstallOptions', 'guard05Command', 'runTwoStep', 'beforeCandidateWrite',
]
const findForbidden = text => FORBIDDEN_PROD_TOKENS.filter(tok => text.includes(tok))

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't05-ts-build-'))
try {
  // A successful in-place bundle does not prove that the sealed VM inputs are complete.
  const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: worktree, encoding: 'utf8', windowsHide: true }).trim()
  const { cwd } = exportPlusInputs(worktree, dir, 'clean-head', revision)
  const archived = await esbuild.build({
    entryPoints: [path.join(cwd, 'upstream/computer-use/cua-windows/src/index.ts')],
    write: false, bundle: true, platform: 'node', format: 'esm', target: 'node22',
    external: ['@deepseek-ai/*', 'zod'], logLevel: 'silent',
  })
  if (findForbidden(archived.outputFiles[0].text).length) throw new Error('隔离归档泄露守卫入口')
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

  // 检测器自证：逐个注入禁用标记，必须全部识别，防恒真检查。
  const detectorSelfTestOk = FORBIDDEN_PROD_TOKENS.every(tok => findForbidden(text + '\n' + tok).includes(tok))
  const foundInProd = findForbidden(text)

  // 离线 harness 单独打包：验证测试入口自身可编译且含守卫与原生桥（与生产完全分离）。
  const harnessOut = path.join(dir, 'harness.mjs')
  const harnessRes = await esbuild.build({
    stdin: {
      contents: [
        'export { installFastControlGuard } from "./fast-control/guard/index.mjs";',
        'export { installBatchGuardBridge } from "./upstream/computer-use/cua-windows/src/batch-guard-bridge.ts";',
      ].join('\n'),
      resolveDir: worktree, loader: 'js',
    },
    outfile: harnessOut, bundle: true, platform: 'node', format: 'esm', target: 'node22', sourcemap: false,
    external: ['@deepseek-ai/*', 'zod'],
    tsconfigRaw: { compilerOptions: { target: 'es2024', useDefineForClassFields: true, verbatimModuleSyntax: false } },
    logLevel: 'warning',
  })
  const harnessCheck = spawnSync(process.execPath, ['--check', harnessOut], { encoding: 'utf8' })
  const harnessText = fs.readFileSync(harnessOut, 'utf8')

  const summary = {
    tsBuildOk: check.status === 0 && res.warnings.length === 0,
    bytes: Buffer.byteLength(text), warnings: res.warnings.length, syntaxExit: check.status,
    guardBundled: foundInProd.includes('GUARD05_RESULT='),
    productionGuardExcluded: foundInProd.length === 0,
    foundInProd,
    detectorSelfTestOk,
    formLinked: ['installBatchGuardBridge', 'armBatchGuard', 'cua_fast_form', 'STALE_PROPOSAL', 'SUBSCRIPTION_UNAVAILABLE',
      'planFields', 'extraFields', 'editCount', 'compactPayload', 'config.compactFormContext'].every(t =>
      text.includes(t) && archived.outputFiles[0].text.includes(t)),
    harnessBuildOk: harnessCheck.status === 0 && harnessRes.warnings.length === 0,
    harnessHasGuardEntry: harnessText.includes('GUARD05_RESULT=') && harnessText.includes('installBatchGuardBridge'),
  }
  console.log(JSON.stringify(summary))
  const ok = summary.tsBuildOk && summary.productionGuardExcluded && summary.detectorSelfTestOk
    && summary.formLinked && summary.harnessBuildOk && summary.harnessHasGuardEntry
  process.exitCode = ok ? 0 : 1
} finally {
  fs.rmSync(dir, { recursive: true, force: true })
}
