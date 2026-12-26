// Isolated, offline DSH. Only the terminal CUA receiver is synthetic: no Windows provider, desktop or model.
import assert from 'node:assert/strict'
import { createRequire, registerHooks } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

assert.ok(process.versions.electron && !process.type)
const requireHost = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'))
assert.equal(requireHost('./package.json').version, '0.3.0-rc.4')
const resolve = spec => pathToFileURL(requireHost.resolve(spec)).href
const load = name => import(resolve('@deepseek-ai/' + name))
const { Context } = await load('cordis')
const { createScope } = await load('dsh-scope')
const { default: Tools, defineTool } = await load('dsh-tools')
const { ToolStep } = await load('dsh-tools/pipeline')
const { PtcToolRegistry } = await load('dsh-tool-registry-ptc')
const root = new Context()
const events = []
const agent = { id: 'offline', session: { id: 'form', firstLiveSeq: 0, header: { isSeeded: false },
  append: (...args) => events.push(args) } }
root.provide('systemPrompt', { tools: () => () => {}, section: () => () => {}, getSectionOrder: () => 0 })
root.provide('sandbox', {})
root.provide('sandboxPolicy', { defaultMode: undefined, resolve: () => ({ mode: 'danger-full-access', workspaceRoot: process.cwd() }) })
root.provide('workingDirectory', { ensure: async () => process.cwd() })
root.provide('agents', { list: () => [agent], get: id => id === agent.id ? agent : undefined })
await root.plugin(Tools)
await root.plugin((await load('dsh-fs-local')).default)
await root.plugin((await load('dsh-subprocess-local')).default)
const dedicated = process.argv[2] === 'dedicated'
const runtime = root.plugin((await load('dsh-ptc-runtime-node')).default, {
  executionMode: dedicated ? 'persistent-in-memory' : 'per-call', scriptPersistence: false,
})
await runtime
const scope = createScope(root, agent)
agent.ctx = scope.ctx
const registry = new PtcToolRegistry(root, { name: dedicated ? 'cua_run_code' : 'run_code', runtime: root.ptcRuntime })
if (dedicated) {
  await root.plugin(await load('dsh-tool-registry-native'))
  root.tools.include(registry)
} else root.tools.setRoot(registry)
const target = { appHandle: 'opaque', windowId: '202' }
const results = []
const tool = (name, execute) => defineTool({ name, description: 'Isolated fixture', execute,
  parameters: name === 'cua' ? { method: { type: 'string' }, params: { type: 'object', additionalProperties: true } } : {},
  output: { schema: { type: 'object', additionalProperties: true }, render: (_, result) => [{ type: 'text', text: JSON.stringify(result) }] } })
const state = { ...target, tree: 'PRIVATE_TREE', snapshotId: 'observation:1' }
const ack = { dispatched: true, foregroundChanged: false }
const slot = { ...target, snapshotId: 'fast:631e4570-e1f4-40b4-99cc-73071c1819fc:observation:1', elementId: '1/2/3' }
const value = '"); await tools.cua({method:"pressKey"}); // ${literal}\n'
const observe = { ...target, showDiff: false, maxElements: 256, maxDepth: 16 }
const receiver = tool('cua', (args, exec) => {
  results.push(exec)
  return args.method === 'getState' ? state : ack
})
const revoke = dedicated ? registry.register(receiver) : root.tools.register(receiver)
const cancel = new AbortController()
let disposition = 'allow'
root.on('tools/pre-execute', async (call, next) => {
  if (call.name === 'cua') {
    if (disposition === 'deny') return { kind: 'deny', reason: 'Denied' }
    if (disposition === 'cancel') cancel.abort()
    if (disposition === 'revoke') revoke()
  }
  return next()
})
root.on('tools/post-execute', async (call, _, next) => {
  if (call.name === 'cua' && disposition === 'lost') {
    return { kind: 'block', feedback: [{ type: 'text', text: 'Receipt lost after delivery' }] }
  }
  return next()
})
root.tools.guard(call => {
  if (call.name === 'cua' && disposition === 'guard') return { reason: 'revoked' }
})
const pipelineUrl = resolve('@deepseek-ai/dsh-tools/pipeline')
const toolsUrl = resolve('@deepseek-ai/dsh-tools')
const hooks = registerHooks({ resolve(spec, context, next) {
  if (spec === '@deepseek-ai/dsh-tools') return { url: toolsUrl, shortCircuit: true }
  if (spec === '@deepseek-ai/dsh-tools/pipeline') return { url: pipelineUrl, shortCircuit: true }
  return next(spec, context)
} })
const { bindCua } = await import('../../../fast-control/forms/host-dispatch.mjs')
hooks.deregister()
let form
const disposeProbe = root.tools.register(tool('cua_fast_form', async (_, exec) => {
  form = exec
  const call = bindCua(root, exec)
  assert.deepEqual(await call('getState', observe, exec.signal), state)
  await assert.rejects(call('pressKey', slot, exec.signal))
  await assert.rejects(call('invoke', { ...slot, snapshotId: state.snapshotId }, exec.signal))
  await assert.rejects(call('invoke', { ...slot, windowId: '303' }, exec.signal))
  await assert.rejects(call('invoke', { ...slot, snapshotId: slot.snapshotId + 'wrong' }, exec.signal))
  assert.deepEqual(await call('setValue', { ...slot, value }, exec.signal), ack)
  await assert.rejects(call('invoke', slot, exec.signal))
  assert.deepEqual(await call('getState', observe, exec.signal), state)
  assert.deepEqual(await call('invoke', slot, exec.signal), ack)
  assert.deepEqual(await call('getState', observe, exec.signal), state)
  disposition = 'lost'
  await assert.rejects(call('invoke', slot, exec.signal), error => error.dispatched === undefined)
  await assert.rejects(call('invoke', slot, exec.signal))
  for (disposition of ['deny', 'guard', 'cancel', 'revoke']) {
    const signal = disposition === 'cancel' ? cancel.signal : exec.signal
    const expected = ['deny', 'guard'].includes(disposition) ? { dispatched: false } : undefined
    await assert.rejects(call('getState', observe, signal), expected)
  }
  return { ok: true }
}))
const step = ToolStep.capture(root.tools, agent)
const batch = await root.tools.execute({ agent, toolStep: step, signal: AbortSignal.timeout(15000), calls: [
  dedicated ? { id: 'first', name: 'cua_fast_form', arguments: '{}' } :
    { id: 'first', name: 'run_code', arguments: JSON.stringify({ code: 'inspect(await tools.cua_fast_form({}))', description: 'Verify form' }) },
] })
const result = batch.results[0].result
assert.equal(result.isError, false, result.error?.message)
assert.doesNotMatch(JSON.stringify([events, result]), /PRIVATE_TREE/)
assert.deepEqual(results.map(r => r.arguments), [
  { method: 'getState', params: observe }, { method: 'setValue', params: { ...slot, value } },
  { method: 'getState', params: observe }, { method: 'invoke', params: slot },
  { method: 'getState', params: observe }, { method: 'invoke', params: slot },
])
assert.equal(results[0].schema.name, 'cua')
assert.equal(results[0].agent, agent)
assert.equal(results[0].toolStep, step)
if (dedicated) {
  assert.ok(results[0].parent.token)
  assert.notEqual(results[0].rootCallId, 'first')
} else {
  assert.equal(results[0].rootCallId, 'first')
  assert.equal(results[0].parent.token, form.token)
  assert.equal(results[0].parent.host, form.host)
}
disposeProbe()
disposition = 'allow'
const { checkLoop } = await import('./loop.mjs')
await checkLoop({ root, agent, registry, dedicated, load, resolve, tool, bindCua, events, ToolStep })
if (dedicated) await root.ptcRuntime.release(agent)
await scope.dispose()
await runtime.dispose()
console.log('offline form passed')
