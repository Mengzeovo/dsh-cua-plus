import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { helper, winBin } from '../../../rc4/host/guard.mjs'
import { linkTools } from '../../../rc4/host/plus.mjs'
import { DSH_ASAR_SHA256 } from './plan.mjs'
import { DESKTOP_SHA256, NATIVE_SHA256, HELPER_CONFIG_SHA256, listRuntimeFiles, checkStockInvoke, verifyRuntimeSource, copyRuntimeToRoot, assemblePlusFromBuild } from './runtime.mjs'
import { createMcpStdioClient } from './mcp-stdio.mjs'
import { computeGuestPins } from './pins-probe.mjs'
import { preflightLocal } from './bundle.mjs'
import { runStockOnce, runBatch } from './orchestrator.mjs'

function makeFakeRuntime(t) {
  const base = mkdtempSync(join(tmpdir(), 'c031-rt-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const src = join(base, 'side-by-side-current')
  const sharp = 'resources/app.asar.unpacked/dsh/node_modules/@img/sharp-win32-x64/lib'
  const files = {
    'DeepSeek Harness.exe': Buffer.from('exe-bytes'),
    'icudtl.dat': Buffer.from('icu'), 'ffmpeg.dll': Buffer.from('ff'),
    'snapshot_blob.bin': Buffer.from('sb'), 'v8_context_snapshot.bin': Buffer.from('vs'),
    'resources/app.asar': Buffer.from('asar-content'),
    [helper]: Buffer.from('helper-exe'), [helper + '.config']: Buffer.from('helper-config'),
    [winBin + '/CuaProtocol.dll']: Buffer.from('proto-dll'),
    [sharp + '/sharp-win32-x64.node']: Buffer.from('sharp-node'),
  }
  for (const k of Object.keys(linkTools)) files[k] = Buffer.from('pnpm-' + k.split('/').pop())
  for (const [rel, buf] of Object.entries(files)) {
    mkdirSync(dirname(join(src, ...rel.split('/'))), { recursive: true })
    writeFileSync(join(src, ...rel.split('/')), buf)
  }
  for (const rel of listRuntimeFiles(src)) {
    const dst = join(src, ...rel.split('/'))
    mkdirSync(dirname(dst), { recursive: true })
    if (!existsSync(dst)) writeFileSync(dst, Buffer.from('rt:' + rel))
  }
  writeFileSync(join(dirname(join(src, ...helper.split('/'))), 'helper.log'), Buffer.from('secret-log'))
  const fakeSha = p => {
    const norm = p.replace(/\\/g, '/')
    if (norm.endsWith('/resources/app.asar')) return DSH_ASAR_SHA256
    if (norm.endsWith('/DeepSeek Harness.exe')) return DESKTOP_SHA256
    if (norm.endsWith('/' + helper)) return NATIVE_SHA256
    if (norm.endsWith('.exe.config')) return HELPER_CONFIG_SHA256
    for (const [rel, h] of Object.entries(linkTools)) if (norm.endsWith(rel)) return h
    return 'f'.repeat(64)
  }
  return { base, src, fakeSha }
}

test('listRuntimeFiles is explicit whitelist excluding logs and arbitrary extra files', t => {
  const { src } = makeFakeRuntime(t)
  writeFileSync(join(src, 'random-user-file.txt'), 'nope')
  const list = listRuntimeFiles(src)
  assert.ok(list.includes('DeepSeek Harness.exe') && list.includes('resources/app.asar') && list.includes(helper))
  assert.ok(!list.some(f => f.endsWith('.log') || f.endsWith('random-user-file.txt')))
  assert.equal(new Set(list).size, list.length)
})

test('verifyRuntimeSource enforces 0.4.0-rc.1 asar hash, helper config hash, and rejects missing files', t => {
  const { src, fakeSha } = makeFakeRuntime(t)
  const ok = verifyRuntimeSource(src, { sha: fakeSha })
  assert.equal(ok.appAsar, DSH_ASAR_SHA256)
  assert.throws(() => verifyRuntimeSource(src, { sha: p => p.endsWith('app.asar') ? '0'.repeat(64) : fakeSha(p) }), /app\.asar|0\.4\.0-rc\.1/)
  assert.throws(() => verifyRuntimeSource(src, { sha: p => p.endsWith('.exe.config') ? '0'.repeat(64) : fakeSha(p) }))
})

test('a replacement fingerprint does not inherit a stock invoke contract', () => {
  assert.throws(() => checkStockInvoke('f'.repeat(64)), /STOCK_INVOKE_FOREGROUND_UNVERIFIED/)
})

for (const run of [runStockOnce, runBatch]) {
  test(`${run.name} refuses the dispatch-only stock helper locally before staging or transport`, async t => {
    const { base, src, fakeSha } = makeFakeRuntime(t)
    const opts = { mainRepo: base, revision: 'a'.repeat(40), runtimeDir: src, batchId: 'c031-test',
      workDir: join(base, 'stage'), evidenceDir: join(base, 'evidence') }
    const local = args => preflightLocal({ ...args, sha: fakeSha })
    assert.equal(local(opts).appAsar, DSH_ASAR_SHA256) // Still an exportable runtime.
    let contacts = 0
    const unexpected = () => { contacts++; throw new Error('must not stage or contact transport') }
    await assert.rejects(run(opts, { preflightLocal: local, stageBundle: unexpected,
      get transport() { return unexpected() },
    }), /STOCK_INVOKE_FOREGROUND_UNSAMPLED/)
    assert.equal(contacts, 0)
    assert.ok(!existsSync(opts.workDir) && !existsSync(opts.evidenceDir))
  })
}

test('copyRuntimeToRoot copies whitelist into isolated root and never mutates side-by-side source', t => {
  const { src, fakeSha } = makeFakeRuntime(t)
  const before = readFileSync(join(src, 'resources/app.asar'))
  const dst = join(src, '..', 'isolated-root')
  const res = copyRuntimeToRoot({ runtimeDir: src, root: dst, sha: fakeSha })
  assert.ok(res.filesCopied >= 10)
  assert.ok(existsSync(join(dst, 'DeepSeek Harness.exe')))
  assert.ok(existsSync(join(dst, ...helper.split('/'))))
  assert.equal(existsSync(join(dst, 'random-user-file.txt')), false)
  assert.ok(!existsSync(join(dst, ...helper.split('/').slice(0, -1), 'helper.log')))
  assert.ok(readFileSync(join(src, 'resources/app.asar')).equals(before))
  assert.throws(() => copyRuntimeToRoot({ runtimeDir: src, root: src, sha: fakeSha }))
})

test('assemblePlusFromBuild copies exact payload only into root/plus', t => {
  const { src } = makeFakeRuntime(t)
  const build = join(src, 'build-tree'), dest = join(src, 'plus-out')
  for (const f of ['package.json', 'cordis.patch.yml', 'dev/cua-mcp.patch.yml', 'icon.svg', 'lib/windows.js', 'lib/adapter.mjs']) {
    mkdirSync(join(build, ...f.split('/').slice(0, -1)), { recursive: true })
    writeFileSync(join(build, ...f.split('/')), f === 'package.json' ? '{"name":"dsh-cua-plus","version":"0.3.1-rc.1"}' : 'body:' + f)
  }
  const res = assemblePlusFromBuild({ buildDir: build, destDir: dest, payloadFiles: ['package.json', 'lib/windows.js'] })
  assert.deepEqual(res.files, ['package.json', 'lib/windows.js'])
  assert.equal(existsSync(join(dest, 'lib/windows.js')), true)
  assert.equal(existsSync(join(dest, 'lib/adapter.mjs')), false)
  assert.throws(() => assemblePlusFromBuild({ buildDir: build, destDir: dest, payloadFiles: ['missing.js'] }))
})

test('mcp-stdio initialize uses elicitation.form, answers ping/elicit, declines unknown requests', async () => {
  const childOut = new PassThrough(), childIn = new PassThrough()
  const sent = []
  childIn.on('data', d => { for (const l of d.toString().split('\n')) if (l) sent.push(JSON.parse(l)) })
  const child = { stdout: childOut, stdin: childIn }
  const elicits = []
  const client = createMcpStdioClient({ child, onElicit: p => { elicits.push(p); return { action: 'decline' } } })
  const initP = client.initialize({ timeoutMs: 2000 })
  const initReq = sent.find(m => m.method === 'initialize')
  assert.deepEqual(initReq.params.capabilities.elicitation, { form: {} })
  assert.equal(initReq.params.protocolVersion, '2025-06-18')
  childOut.write(JSON.stringify({ jsonrpc: '2.0', id: initReq.id, result: { protocolVersion: '2025-06-18' } }) + '\n')
  await initP
  assert.ok(sent.some(m => m.method === 'notifications/initialized'))
  childOut.write(JSON.stringify({ jsonrpc: '2.0', id: 77, method: 'ping' }) + '\n')
  childOut.write(JSON.stringify({ jsonrpc: '2.0', id: 78, method: 'elicitation/create', params: { mode: 'form' } }) + '\n')
  childOut.write(JSON.stringify({ jsonrpc: '2.0', id: 79, method: 'roots/list' }) + '\n')
  await new Promise(r => setTimeout(r, 30))
  assert.deepEqual(sent.find(m => m.id === 77), { jsonrpc: '2.0', id: 77, result: {} })
  assert.deepEqual(sent.find(m => m.id === 78), { jsonrpc: '2.0', id: 78, result: { action: 'decline' } })
  assert.equal(sent.find(m => m.id === 79).error.code, -32601)
  assert.equal(elicits.length, 1)
  client.close()
})

test('mcp-stdio declines elicitation when answer callback throws and never auto-accepts', async () => {
  const childOut = new PassThrough(), childIn = new PassThrough()
  const sent = []
  childIn.on('data', d => { for (const l of d.toString().split('\n')) if (l) sent.push(JSON.parse(l)) })
  const client = createMcpStdioClient({ child: { stdout: childOut, stdin: childIn }, onElicit: () => { throw new Error('boom') } })
  childOut.write(JSON.stringify({ jsonrpc: '2.0', id: 'e1', method: 'elicitation/create', params: {} }) + '\n')
  await new Promise(r => setTimeout(r, 20))
  assert.deepEqual(sent[0], { jsonrpc: '2.0', id: 'e1', result: { action: 'decline' } })
  client.close()
})

test('computeGuestPins returns guestFiles result only when dsh is 0.4.0-rc.1 and asar hash pinned', () => {
  const goodFiles = { archive: '1'.repeat(64), target: '2'.repeat(64), electronExe: '3'.repeat(64), asar: DSH_ASAR_SHA256 }
  const ok = computeGuestPins({ root: '/r', side: 'S', guestFilesImpl: () => ({ dsh: '0.4.0-rc.1', files: goodFiles }) })
  assert.deepEqual(ok, { dsh: '0.4.0-rc.1', files: goodFiles })
  assert.throws(() => computeGuestPins({ root: '/r', side: 'S', guestFilesImpl: () => ({ dsh: '0.3.0-rc.4', files: goodFiles }) }))
  assert.throws(() => computeGuestPins({ root: '/r', side: 'S', guestFilesImpl: () => ({ dsh: '0.4.0-rc.1', files: { ...goodFiles, asar: 'b'.repeat(64) } }) }))
})
test('current desktop preflight rejects stale helper, Electron or pnpm even with the pinned ASAR', t => {
  const { src, fakeSha } = makeFakeRuntime(t)
  for (const rel of [helper, 'DeepSeek Harness.exe', ...Object.keys(linkTools)]) {
    const sha = p => p === join(src, rel) ? '0'.repeat(64) : fakeSha(p)
    assert.throws(() => verifyRuntimeSource(src, { sha }), /fingerprint/, rel)
  }
})
