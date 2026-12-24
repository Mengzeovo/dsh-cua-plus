// Statically linked only by build-guard05. No request parameters select a target, action, script or value.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { installBatchGuardBridge } from '../../../upstream/computer-use/cua-windows/src/batch-guard-bridge.ts'
import { installGuard05Request } from './guard05-host.mjs'
import { checkPrefix05, textTarget05, values05 } from './guard05-contract.mjs'

export function installGuard05Vm(ctx, config, native, runtime, backendRevision) {
  const env = process.env, root = dirname(process.execPath), id = basename(root)
  const plus = join(root, 'plus'), home = join(root, 'home')
  const path = name => join(root, 'guard05-' + name)
  const json = file => JSON.parse(readFileSync(file, 'utf8'))
  const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex')
  assert.match(id, /^rc4-[0-9a-f]{8}-[0-9a-f]{4}$/)
  assert.equal(env.COMPUTERNAME, 'DSH-CUA-WIN11')
  assert.equal(env.DSH_CUA_ENV, 'vm')
  assert.equal(env.DSH_CUA_VARIANT, id)
  assert.equal(env.DSH_HOME, home)
  assert.equal(env.DSH_CUA_HOME, home)
  assert.equal(env.DSH_CUA_CONSENT, 'elicit')
  assert.equal(env.DSH_CUA_PLUS_DIR, plus)
  assert.equal(env.DSH_CUA_PATCH, join(plus, 'dev/cua-mcp.patch.yml'))
  assert.deepEqual(process.argv.slice(-4), ['--profile', 'cua-mcp', '--patch', env.DSH_CUA_PATCH])
  const manifest = json(join(root, 'measurement.json'))
  assert.equal(manifest.id, id)
  assert.equal(manifest.feature, 'v030-guard05')
  assert.equal(manifest.build.backendRevision, backendRevision)
  assert.equal(digest(join(plus, 'lib/windows.js')), manifest.build.js)
  assert.equal(digest(join(plus, 'native/bin/win-x64/dsh-cua-windows.exe')), manifest.build.exe)
  const protocol = 'native/bin/win-x64/CuaProtocol.dll'
  assert.equal(digest(join(plus, protocol)), manifest.build.files[protocol])
  assert.equal(digest(env.DSH_CUA_PATCH), manifest.build.patch)
  assert.ok(!existsSync(path('request.json')) && !existsSync(path('result.json')))
  const bridge = installBatchGuardBridge(ctx, config, native, runtime)
  const prefixes = []
  let request, target
  function prefix(index) {
    const streams = {}
    for (const role of ['A', 'B']) {
      const lines = readFileSync(path(role + '.jsonl'), 'utf8')
      assert.ok(lines.endsWith('\n') && lines.length < 2_000_000)
      streams[role] = lines.trimEnd().split('\n').map(line => JSON.parse(line))
    }
    const now = Date.now()
    assert.ok(now >= request.issuedAt && now - request.issuedAt < 30000)
    checkPrefix05(id, request.windows, streams, index, now, request.baseline)
    return { A: streams.A.length, B: streams.B.length, checkedAt: now }
  }
  installGuard05Request(ctx, bridge, {
    id, provenanceKind: 'isolated-vm-candidate',
    prepare(state) {
      request = json(path('request.json'))
      assert.equal(request.id, id)
      assert.equal(request.hostPid, process.pid)
      assert.equal(request.backendRevision, backendRevision)
      assert.equal(request.appHandle, state.appHandle)
      assert.equal(request.archive, digest(join(root, 'bundle.tar')))
      prefix(0)
      target = textTarget05(state, request.windows.B, '')
      return { elementId: target, foreground: request.windows.A.hwnd }
    },
    beforeWrite({ index, state, params }) {
      assert.equal(state.appHandle, request.appHandle)
      assert.equal(textTarget05(state, request.windows.B, index ? values05(id)[0] : ''), target)
      prefixes.push({ ...prefix(index), snapshotId: params.snapshotId })
    },
    save(report) {
      writeFileSync(path('result.json'), JSON.stringify({ id, hostPid: process.pid, backendRevision, target, prefixes, report }), { flag: 'wx' })
    },
  })
}
