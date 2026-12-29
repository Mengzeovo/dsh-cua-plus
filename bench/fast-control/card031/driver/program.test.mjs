import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { bindingCall, cardCall } from './program.mjs'

const target = { taskId: 'ea123', appHandle: 'app031', windowId: '123', scenario: 'clear' }
const values = ['R031-01-ea123', 'N031-02-ea123', 'T031-03-ea123']

test('both sides reject a blank application or non-string window before dispatch', () => {
  for (const side of ['S', 'P']) {
    assert.throws(() => cardCall(side, { ...target, appHandle: '   ' }))
    assert.throws(() => cardCall(side, { ...target, windowId: 123 }))
  }
})

test('P is one dedicated form tool with three exact fields and no candidate or model route', () => {
  const call = cardCall('P', target)
  assert.equal(call.name, 'cua_fast_form')
  assert.deepEqual(JSON.parse(call.arguments), { enabled: true, appHandle: 'app031', windowId: '123', taskId: 'ea123',
    field: '编号', value: values[0], extraFields: [{ field: '备注', value: values[1] }, { field: '标题', value: values[2] }],
    confirm: '确认', receipt: 'OK-R031-ea123', timeoutMs: 6000 })
})

// Run the generated, self-contained S program only against a synthetic window.
function stock({ scenario = 'clear', change = tree => tree, invoke, set, advance = 0, freezeClock = false } = {}) {
  const call = cardCall('S', { ...target, scenario })
  assert.equal(call.name, 'cua_run_code')
  const actions = [], fields = ['', '', '']
  let receipt = false, read = 0, now = 0
  const win = {
    windowId: target.windowId,
    async getAccessibilityTree(options) {
      assert.equal(JSON.stringify(options), JSON.stringify({ showDiff: false, maxElements: 256, maxDepth: 16 }))
      actions.push('read'); read++; now += advance
      const lines = ['- [42/1] Window "Card031-ea123"']
      for (const [i, label] of ['编号', '备注', '标题'].entries()) {
        if (scenario === 'delayed' && i === 2 && read <= 2) continue
        lines.push(`  - [42/${i + 2}] Edit valueWritable=true "${label}" = "${fields[i]}" automationId="${label}" patterns=["Value"]`)
      }
      lines.push('  - [42/5] Button "确认" patterns=["Invoke"]')
      if (receipt) lines.push('  - [42/6] Text "OK-R031-ea123"')
      return change(lines.join('\n'), read)
    },
    async setValue(id, value) {
      actions.push(['write', id, value]); fields[Number(id.split('/')[1]) - 2] = value
      return set ? set(id) : { dispatched: true, foregroundChanged: false }
    },
    async invoke(id) {
      actions.push(['invoke', id]); receipt = true
      return invoke ? invoke() : { dispatched: true, foregroundChanged: false }
    },
  }
  const globals = { card031: { app: { appHandle: 'app031' }, win }, performance: { now: () => now },
    setTimeout(fn, ms) { if (!freezeClock) now += ms; fn() }, inspect() {} }
  const result = runInNewContext(`(async () => {${JSON.parse(call.arguments).code}})()`, globals)
  return { actions, result }
}

test('S waits for the third edit, observes all three after each write and invokes exactly once', async () => {
  const { actions, result } = stock({ scenario: 'delayed' })
  await result
  assert.deepEqual(actions, ['read', 'read', 'read', ['write', '42/2', values[0]], 'read',
    ['write', '42/3', values[1]], 'read', ['write', '42/4', values[2]], 'read', ['invoke', '42/5'], 'read'])
})

test('stale, ambiguous, unreadable or non-writable controls prevent the first write', async () => {
  for (const change of [
    s => s + '\n  - [42/7] Text "OK-R031-ea123"',
    s => s + '\n  - [42/8] Button "确认"',
    s => s.replace('42/3', '42/2'), s => s.replace('ea123', 'ea124'),
    s => s.replace('Button', 'Button disabled'), s => s.replace('valueWritable=true', 'valueWritable=false'),
    s => s.replace('valueWritable=true', 'valueWritable=false valueWritable=true'),
    s => s + '\n[Child list incomplete.]',
  ]) {
    const { result, actions } = stock({ change })
    await assert.rejects(result, /INVALID_FRAME/)
    assert.deepEqual(actions, ['read'])
  }
})

test('fail closed on field drift, replacement and ambiguous action outcomes, without replay', async () => {
  for (const change of [
    s => s.replace('R031-', 'wrong-'), s => s.replace('42/3', '42/9999'),
    s => s.replace('"标题" = ""', '"标题" = "external"'),
  ]) {
    const { result, actions } = stock({ change: (s, n) => n === 2 ? change(s) : s })
    await assert.rejects(result, /INVALID_FRAME/)
    assert.equal(actions.length, 3)
  }
  for (const opts of [{ set: () => ({ dispatched: false }) }, { invoke: () => { throw new Error('lost') } }]) {
    const { result, actions } = stock(opts)
    await assert.rejects(result, /UNCONFIRMED_WRITE|lost/)
    assert.equal(actions.length, opts.set ? 2 : 8)
  }
})

test('S requires confirmed dispatch even if the receiver already produced a receipt', async () => {
  for (const dispatched of [false, undefined, 'true']) {
    const { result, actions } = stock({ invoke: () => ({ dispatched }) })
    await assert.rejects(result, /UNCONFIRMED_INVOKE/)
    assert.deepEqual(actions.at(-1), ['invoke', '42/5'])
    assert.equal(actions.filter(a => a[0] === 'invoke').length, 1)
  }
})

test('timeouts stop writes and the 80-frame budget is never exceeded, even without a receipt', async () => {
  const expired = stock({ advance: 6000 })
  await assert.rejects(expired.result, /TIMEOUT/)
  assert.deepEqual(expired.actions, ['read'])
  const change = s => s.split('\n').filter(row => !row.includes('OK-')).join('\n')
  const capped = stock({ change, freezeClock: true })
  await assert.rejects(capped.result, /OBSERVATION_LIMIT/)
  assert.equal(capped.actions.filter(a => a === 'read').length, 80)
  const lost = stock({ change })
  await assert.rejects(lost.result, /TIMEOUT/)
  assert.equal(lost.actions.filter(a => a[0] === 'invoke').length, 1)
})

test('the common setup binds only the pre-authorized live selector and exact foreground-independent window', async () => {
  const call = bindingCall({ taskId: 'ea123', appId: 'native.selector', windowId: '123' })
  const code = `(async () => {${JSON.parse(call.arguments).code}})()`
  const win = { windowId: '123' }
  const app = { appHandle: 'app031', async getWindows() { return [{ ...win, isOnScreen: true, title: 'Card031-ea123' }] },
    async getWindow(id) { assert.equal(id, '123'); return win } }
  let grants = 0
  const cua = {
    async getCapabilities() { return { platform: 'windows', sessionLocked: false, systemInput: false } },
    async listApps() { return [{ id: 'native.selector', isRunning: true }] },
    async getApp(id) { grants++; assert.equal(id, 'native.selector'); return app },
  }
  const context = { cua, inspect() {} }
  await runInNewContext(code, context)
  assert.equal(context.card031.win, win)
  await assert.rejects(runInNewContext(code, context))
  cua.listApps = async () => [{ id: 'other', isRunning: true }]
  await assert.rejects(runInNewContext(code, { cua, inspect() {} }))
  assert.equal(grants, 1)
})
