import test from 'node:test'
import assert from 'node:assert/strict'
import { installFastForm } from '../../../fast-control/forms/plugin.mjs'

test('registered tool denies model/config overrides, exits when unloaded, never requests new app access', async () => {
  const agent = { id: 'owner' }
  let tool, dispose
  const ctx = { tools: { register(t) { tool = t } }, agents: { get: () => agent }, effect(cb) { dispose = cb() } }
  const opts = { enabled: true, taskId: 't1', appHandle: 'approved', windowId: '121', field: 'textB', value: 'abc',
    confirm: 'submitB', receipt: 'ok-abc', timeoutMs: 2000 }
  const exec = { agent, signal: new AbortController().signal }
  installFastForm(ctx, {}, () => { throw new Error('must not dispatch') })
  assert.equal(tool.name, 'cua_fast_form')
  assert.equal((await tool.execute({ ...opts, grant: {} }, exec)).reason, 'INVALID_TASK')
  assert.equal((await tool.execute(opts, { ...exec, agent: { id: 'owner' } })).reason, 'AGENT_UNAVAILABLE')
  dispose()
  assert.equal((await tool.execute(opts, exec)).reason, 'AGENT_UNAVAILABLE')
})
