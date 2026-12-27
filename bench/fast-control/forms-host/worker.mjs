import assert from 'node:assert/strict'
import { openHost } from './harness.mjs'

const host = await openHost(process.argv[2] === 'dedicated')
const { root, agent, registry, dedicated, tool, bindCua, events, ToolStep } = host
const target = { appHandle: 'opaque', windowId: '202' }
const results = []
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
await checkLoop(host)
await host.close()
console.log('offline form passed')
