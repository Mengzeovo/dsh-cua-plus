// 构建插件运行所需的两部分：
//   ts     —— 把 upstream/computer-use/cua-windows/src 打包成 lib/windows.js（DSH 自带的包都作为外部依赖，运行时由 DSH 提供）；
//   native —— 用 .NET SDK 发布 C# 辅助程序到 native/bin/win-x64。
// 用法：node scripts/build.mjs [ts|native]（不带参数两样都构建）。
import { spawnSync } from 'node:child_process'
import { existsSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const provider = join(root, 'upstream', 'computer-use', 'cua-windows')
const only = process.argv[2]

async function buildTs() {
  const { build } = await import('esbuild')
  await build({
    entryPoints: [join(provider, 'src', 'index.ts')],
    outfile: join(root, 'lib', 'windows.js'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    sourcemap: 'linked',
    // DSH 安装目录里的包由 DSH 的运行时解析器提供，不能打进来，否则会出现两份不同的实例。
    // 运行时只给 package.json 里声明过的包解析（dependencies / peerDependencies），所以这些外部包都要写进 peerDependencies。
    external: ['@deepseek-ai/*', 'zod'],
    // 上游 tsconfig 继承大仓库根目录的 tsconfig.base.json，这里不存在；只给出影响生成代码的选项（与上游一致）。
    tsconfigRaw: { compilerOptions: { target: 'es2024', useDefineForClassFields: true, verbatimModuleSyntax: false } },
    logLevel: 'info',
  })
}

function dotnet() {
  const local = join(process.env.LOCALAPPDATA ?? '', 'Microsoft', 'dotnet', 'dotnet.exe')
  return existsSync(local) ? local : 'dotnet'
}

function buildNative() {
  const output = join(root, 'native', 'bin', 'win-x64')
  rmSync(output, { recursive: true, force: true })
  const r = spawnSync(dotnet(), [
    'publish', join(provider, 'native', 'entry', 'CuaWindows.csproj'),
    '--configuration', 'Release', '--runtime', 'win-x64', '--self-contained', 'true',
    '--output', output, '-p:EnableWindowsTargeting=true', '-p:CuaFastFormGuard=true',
    '-p:RestoreLockedMode=true', '-p:NuGetAudit=false', '-p:DebugType=None', '-p:DebugSymbols=false',
  ], { stdio: 'inherit', env: { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1' } })
  if (r.status !== 0) throw new Error(`dotnet publish 失败（退出码 ${r.status}）`)
}

if (!only || only === 'ts') await buildTs()
if (!only || only === 'native') buildNative()
