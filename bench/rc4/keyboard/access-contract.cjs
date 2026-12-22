// Run directly in the shipping Electron's Node mode. No profile, DSH boot or native connection.
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { createHash } = require('node:crypto')
const { createRequire, registerHooks, stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const { pathToFileURL } = require('node:url')
const { test } = require('node:test')

function officialClasses() {
  assert.ok(process.versions.electron && process.env.ELECTRON_RUN_AS_NODE === '1')
  const req = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'))
  for (const name of ['dsh', 'dsh-cua']) assert.equal(req(`@deepseek-ai/${name}/package.json`).version, '0.3.0-rc.4')
  const src = '@deepseek-ai/dsh-cua/src/'
  const policy = req.resolve(src + 'application-access.ts')
  const base = new URL('.', pathToFileURL(policy)).href
  // Strip types only from this installation's exported CUA sources. Match every loaded source to the checkout.
  const hooks = registerHooks({
    load(url, context, next) {
      if (!url.startsWith(base) || !url.endsWith('.ts')) return next(url, context)
      const file = url.slice(base.length)
      assert.match(file, /^[a-z-]+[.]ts$/)
      const source = readFileSync(new URL(url), 'utf8').replaceAll('\r\n', '\n')
      const input = join(__dirname, '../../../upstream/computer-use/cua/src', file)
      assert.equal(source, readFileSync(input, 'utf8').replaceAll('\r\n', '\n'))
      console.log(file, createHash('sha256').update(source).digest('hex'))
      return { format: 'module', shortCircuit: true, source: stripTypeScriptTypes(source, { mode: 'transform' }) }
    },
  })
  try {
    const { ApplicationAccess, ApplicationAuthorizationResult } = req(policy)
    const { CuaPermissionStore } = req(src + 'permission-store.ts')
    return { ApplicationAccess, ApplicationAuthorizationResult, CuaPermissionStore }
  } finally { hooks.deregister() }
}

test('session access survives forgetting remembered grants; invalidation during preparation prevents all subsequent dispatch', async t => {
  const { ApplicationAccess, ApplicationAuthorizationResult, CuaPermissionStore } = officialClasses()
  const signal = new AbortController().signal
  const id = ApplicationAuthorizationResult.parse({ id: '4'.repeat(64), name: 'Fictional K4 test application' })
  const client = () => ({ disposed: false, onFailed() { return () => {} }, async dispose() { this.disposed = true } })
  const owner = client()
  const questions = { async ask({ agent, questions: [q] }) {
    assert.equal(q.id, 'cua-app-access')
    const choice = { 'test-owner': 'Allow for this session', 'test-once': 'Deny', 'test-other': 'Always deny' }[agent.id]
    assert.ok(q.options.some(o => o.label === choice))
    return { answers: [{ id: q.id, selected: [choice] }] }
  } }
  // The official test fixture (cua/tests/permission-fixture.ts) advertises the same capability in memory.
  const ctx = { get: name => name === 'userQuestions' ? questions : undefined, effect: () => {} }
  class MemoryStore extends CuaPermissionStore { get persistent() { return true } }
  const store = new MemoryStore(ctx, [id], 1000)
  const access = new ApplicationAccess(ctx, { store })
  t.after(() => access.dispose())
  const calls = []
  const run = (name, prepare) => access.run(owner, 'owner', signal, async () => { calls.push(name) }, prepare)
  await access.select({ id: 'test-owner' }, owner, 'owner', id, signal)
  await run('before')
  await access.revoke(id.id)
  assert.deepEqual((await access.status()).allowedApps, [])
  await run('after-forget')
  await assert.rejects(access.select({ id: 'test-once' }, client(), 'once', id, signal), /APP_ACCESS_DENIED/)
  await run('after-one-time-denial')
  const invalidate = async () => {
    await assert.rejects(access.select({ id: 'test-other' }, client(), 'other', id, signal), /APP_ACCESS_DENIED/)
  }
  await assert.rejects(run('during-prepare', invalidate), /APP_ACCESS_REVOKED/)
  await assert.rejects(run('stale'), /APP_ACCESS_REVOKED/)
  assert.deepEqual(calls, ['before', 'after-forget', 'after-one-time-denial'])
})
