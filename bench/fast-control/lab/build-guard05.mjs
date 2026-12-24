// This file runs only inside the disposable Git export. Never patch the checkout or the standard build.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { build } from 'esbuild'

const root = resolve(import.meta.dirname, '../../..')
assert.equal(process.cwd(), root)
assert.equal(basename(root), 'plus')
assert.match(basename(dirname(root)), /^rc4-[0-9a-f]{8}-[0-9a-f]{4}$/)
assert.ok(!existsSync(join(root, '.git')) && !existsSync(join(root, 'lib/windows.js')))
const revision = process.argv[2]
assert.match(revision, /^[0-9a-f]{40}$/)
const provider = join(root, 'upstream/computer-use/cua-windows')
const src = join(provider, 'src')
const entry = readFileSync(join(src, 'index.ts'), 'utf8')
const call = '  installCua(ctx, config, {'
const mount = '  installTaskModelRoute(ctx)'
for (const anchor of [call, mount]) assert.equal(entry.split(anchor).length, 2, 'unexpected Windows entry')
const contents = [
  "import { installGuard05Vm } from '../../../../bench/fast-control/lab/guard05-vm.mjs'",
  entry.replace(call, '  const native = installCua(ctx, config, {')
    .replace(mount, `  installGuard05Vm(ctx, config, native, runtime, '${revision}')`),
].join('\n')
await build({
  stdin: { contents, resolveDir: src, sourcefile: 'isolated-guard05.ts', loader: 'ts' },
  outfile: join(root, 'lib/windows.js'), bundle: true, platform: 'node', format: 'esm', target: 'node22',
  external: ['@deepseek-ai/*', 'zod'], tsconfigRaw: { compilerOptions: { target: 'es2024', useDefineForClassFields: true } },
})
const local = join(process.env.LOCALAPPDATA, 'Microsoft/dotnet/dotnet.exe')
const output = join(root, 'native/bin/win-x64')
assert.ok(!existsSync(output))
const child = spawnSync(existsSync(local) ? local : 'dotnet', [
  'publish', join(provider, 'native/entry/CuaWindows.csproj'), '--configuration', 'Release',
  '--runtime', 'win-x64', '--self-contained', 'true', '--output', output, '-p:EnableWindowsTargeting=true',
  '-p:DefineConstants=CUA_BATCH_GUARD_HARNESS', '-p:NuGetAudit=false', '-p:RestoreLockedMode=true',
], { stdio: 'inherit' })
assert.equal(child.status, 0, 'candidate helper publish failed')
const helper = readFileSync(join(output, 'dsh-cua-windows.exe'))
assert.ok(helper.includes(Buffer.from('armBatchGuard', 'utf16le')), 'missing native candidate endpoint')
const protocol = readFileSync(join(output, 'CuaProtocol.dll'))
for (const method of ['armBatchGuard', 'getBatchGuardStatus', 'cancelBatchGuard', 'disarmBatchGuard']) {
  assert.ok(protocol.includes(Buffer.from(method, 'utf16le')), 'missing candidate request schema: ' + method)
}
const js = readFileSync(join(root, 'lib/windows.js'), 'utf8')
assert.ok(js.includes(revision) && js.includes('UNBOUND_CANDIDATE_CALL') && js.includes('cua-mcp/guard05'))
