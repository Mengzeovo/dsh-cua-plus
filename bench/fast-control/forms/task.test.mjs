import test from 'node:test'
import { snapshot } from './receipt.mjs'
import assert from 'node:assert/strict'
import { createFormRunner } from '../../../fast-control/forms/task.mjs'

const target = { appHandle: 'app-X', windowId: '123' }
const plan = { enabled: true, taskId: 'trial-1', ...target, field: 'textB', value: 'case-31', confirm: 'submitB', receipt: 'ok-case-31', timeoutMs: 2000 }
const lease = { ...target, guardId: '23e645ac-a01f-4132-ab04-05dc82258b69', baselineForegroundRoot: 456, active: true, stopped: false }

// Model the public Windows observation and action contracts, not the executor's state.
function fixture(models) {
  const events = [], signal = new AbortController(), agent = { id: 'actor' }
  let value = '', receipt = 'ready', seq = 0
  const bridge = {
    async arm(data) { assert.equal(data.snapshotId, 'view-1'); events.push('arm'); return lease },
    async status() { return snapshot(lease, events.filter(e => ['setValue', 'invoke'].includes(e))) },
    async cancel() { events.push('cancel') },
    async disarm() { events.push('disarm'); return { ...lease, active: false } },
  }
  const ui = {
    async call(method, p) {
      assert.equal(p.windowId, '123'); assert.equal(p.appHandle, 'app-X')
      events.push(method)
      if (method === 'getState') {
        const tree = ['- [42/5] Window "sample"',
          `  - [42/11] Edit valueWritable=true selectionWritable=true "textB" = ${JSON.stringify(value)} automationId="textB" patterns=["Value", "Text"]`,
          '  - [42/12] Button "submitB" automationId="submitB" patterns=["Invoke"]',
          `  - [42/13] Text ${JSON.stringify(receipt)}`].join("\n")
        return { ...target, tree, snapshotId: 'view-' + ++seq, truncated: false, hasUnreadableElements: false,
          windows: [{ windowId: '123', title: 'sample', isOnScreen: true }] }
      }
      assert.equal(p.snapshotId, `fast:${lease.guardId}:view-${seq}`)
      if (method === 'setValue') { assert.equal(p.elementId, '42/11'); value = p.value }
      else { assert.equal(method, 'invoke'); assert.equal(p.elementId, '42/12'); receipt = 'ok-' + value }
      return { dispatched: true, foregroundChanged: false }
    },
  }
  const run = createFormRunner({ bridge, bind: () => ui.call, models: () => models })
  return { ui, bridge, signal, events, agent, start: (p = plan) => run(p, { agent, signal: signal.signal }) }
}

test('F: authorized single task fills, verifies and confirms once without model traffic', async () => {
  const f = fixture()
  const report = await f.start()
  assert.equal(report.outcome, 'verified', JSON.stringify(report))
  assert.equal(report.guardDisarmed, true)
  assert.equal(report.writes, 2); assert.equal(report.modelCalls, 0)
  assert.deepEqual(f.events, ['getState', 'arm', 'getState', 'setValue', 'getState', 'invoke', 'getState', 'disarm'])
  assert.ok(!JSON.stringify(report).includes(plan.value))
})

test('single-use opt-in: a refused, repeated or concurrent task cannot queue a second confirmation', async () => {
  for (const change of [{ enabled: false }, { timeoutMs: 9999999 }, { field: '密码' }, { confirm: '支付' }, { route: 'auto' }, { extra: true }]) {
    const f = fixture()
    assert.equal((await f.start({ ...plan, ...change })).reason, 'INVALID_TASK')
    assert.deepEqual(f.events, [])
  }
  const f = fixture()
  const [first, other] = await Promise.all([f.start(), f.start({ ...plan, taskId: 'another' })])
  assert.equal(other.reason, 'WINDOW_BUSY'); assert.equal(first.outcome, 'verified')
  assert.equal((await f.start()).reason, 'TASK_REPLAY')
  assert.equal(f.events.filter(e => e === 'invoke').length, 1)
})

function changeRead(f, change) {
  const call = f.ui.call
  let n = 0
  f.ui.call = async (...args) => {
    const value = await call(...args)
    return args[0] === 'getState' ? change(value, ++n) : value
  }
}

test('delayed controls: wait on fresh complete snapshots only; a reused id is not a readback', async () => {
  const f = fixture()
  changeRead(f, (v, n) => n < 4 ? { ...v, tree: v.tree.replace('textB', 'pending') } : v)
  assert.equal((await f.start()).outcome, 'verified')
  assert.equal(f.events.filter(e => e === 'setValue').length, 1)
  const stale = fixture()
  changeRead(stale, (v, n) => n === 3 ? { ...v, snapshotId: 'view-2' } : v)
  assert.equal((await stale.start()).outcome, 'unknown')
  assert.ok(!stale.events.includes('invoke'))
})

test('lost confirmation reply: verify receipt read-only, never click or write again', async () => {
  for (const delivered of [true, false]) {
    const f = fixture(), call = f.ui.call
    f.ui.call = async (...args) => {
      if (args[0] !== 'invoke') return call(...args)
      if (delivered) await call(...args)
      else f.events.push('invoke')
      throw new Error('sensitive error')
    }
    const r = await f.start()
    assert.equal(r.outcome, delivered ? 'verified' : 'unknown')
    assert.equal(r.confirmation, delivered ? 'receipt-only' : 'unknown')
    assert.equal(f.events.filter(e => e === 'invoke').length, 1)
    assert.ok(!JSON.stringify(r).includes('sensitive'))
  }
})

test('abort or takeover before confirm stops the task and releases the guard', async () => {
  for (const reason of ['cancel', 'takeover', 'wrong-owner', 'stale', 'duplicate', 'hidden']) {
    const f = fixture()
    changeRead(f, (v, n) => {
      if (n !== 3) return v
      if (reason === 'cancel') f.signal.abort()
      if (reason === 'takeover') f.bridge.status = async () => ({ ...lease, stopped: true })
      if (reason === 'wrong-owner') f.bridge.status = async () => ({ ...lease, windowId: '100' })
      if (reason === 'stale') v.truncated = true
      if (reason === 'hidden') v.windows = []
      if (reason === 'duplicate') v.tree += '\n- [42/666] Button "submitB"'
      return v
    })
    const r = await f.start()
    assert.notEqual(r.outcome, 'verified'); assert.equal(r.guardDisarmed, true)
    assert.ok(!f.events.includes('invoke'))
    if (reason === 'cancel') assert.deepEqual(f.events.slice(-2), ['cancel', 'disarm'])
  }
})

const semantic = { ...plan, field: '文号', fieldChoices: ['编号', '备注'], confirm: '确认', confirmChoices: ['校验', '确定'],
  route: 'huoshan/deepseek-v4.1-flash-1214' }
function semanticFixture(propose) {
  const inputs = [], sessions = []
  let closed = 0, authorized = true
  const f = fixture({
    authorizeTask: () => ({ ok: true, grant: { permissionId: 'assigned' } }),
    startTask(params) {
      sessions.push(params)
      return {
        async judge(input) {
          inputs.push(input)
          const i = propose ? await propose(f, inputs.length) : inputs.length - 1
          return { outcome: 'proposal', proposal: { kind: 'choose', candidateIndex: i } }
        },
        audit: () => inputs.map(() => ({ streamAttempts: 1, dedicatedRequests: 1, durationMs: 21, firstTextMs: 11, usage: { inputTokens: 30, outputTokens: 9 } })),
        isAuthorized: () => authorized, close() { closed++ },
      }
    },
  })
  changeRead(f, v => ({ ...v, tree: v.tree.replaceAll('textB', '编号').replaceAll('submitB', '确定') +
    '\n- [42/25] Edit valueWritable=true "备注" = ""\n- [42/26] Button "校验"' }))
  return Object.assign(f, { sessions, inputs, closed: () => closed, revoke: () => { authorized = false } })
}

test('two semantic choices share one authorized session; nothing else leaves the executor', async () => {
  const f = semanticFixture()
  const r = await f.start(semantic)
  assert.equal(r.outcome, 'verified', JSON.stringify(r))
  assert.equal(r.modelCalls, 2); assert.equal(f.closed(), 1); assert.equal(f.sessions.length, 1)
  assert.deepEqual(f.inputs, [
    { subgoal: '文号', candidates: [{ role: 'Edit', label: '编号' }, { role: 'Edit', label: '备注' }] },
    { subgoal: '确认', candidates: [{ role: 'Button', label: '校验' }, { role: 'Button', label: '确定' }] },
  ])
  assert.equal(r.observations, 6)
  assert.deepEqual(r.decisions.map(d => [d.firstTextMs, d.durationMs, d.inputTokens, d.outputTokens]), [[11, 21, 30, 9], [11, 21, 30, 9]])
})

test('stale, revoked, cancelled or invalid advice never turns into an input', async () => {
  for (const cause of ['change', 'revoke', 'cancel', 'unknown', 'takeover', 'wrong-id', 'ambiguous', 'unadmitted']) {
    const f = semanticFixture(async (task, n) => {
      if (cause === 'revoke') task.revoke()
      if (cause === 'cancel') task.signal.abort()
      if (cause === 'takeover') task.bridge.status = async () => ({ ...lease, stopped: true })
      if (cause === 'unknown') return 99
      return n - 1
    })
    changeRead(f, (v, n) => {
      if (cause === 'ambiguous') v.tree += '\n- [42/666] Edit valueWritable=true "备注" = ""'
      if (cause === 'change' && n === 3) v.tree = v.tree.replace('编号', '任意新标签')
      if (cause === 'wrong-id' && n === 3) v.tree = v.tree.replace('42/11', '42/31')
      return v
    })
    const r = await f.start(cause === 'unadmitted' ? { ...semantic, route: undefined } : semantic)
    assert.equal(r.writes, 0, cause); assert.ok(!f.events.includes('setValue'))
    assert.ok(r.guardDisarmed)
  }
})

test('a different control in the same slot or a changed window cannot inherit the planned confirmation', async () => {
  for (const change of ['button', 'window']) {
    const f = fixture()
    changeRead(f, (v, n) => {
      if (n === 3 && change === 'button') v.tree = v.tree.replace('42/12', '42/20')
      if (n === 3 && change === 'window') v.windows[0].title = 'replaced'
      return v
    })
    assert.equal((await f.start()).writes, 1)
    assert.ok(!f.events.includes('invoke'))
  }
})

test('an explicit policy denial before dispatch is not a lost reply; do not probe after denial', async () => {
  const f = fixture(), call = f.ui.call
  f.ui.call = async (...args) => {
    if (args[0] !== 'invoke') return call(...args)
    f.events.push('denied')
    throw Object.assign(new Error('blocked'), { dispatched: false })
  }
  const r = await f.start()
  assert.deepEqual(f.events.slice(-2), ['denied', 'disarm'])
  assert.equal(r.outcome, 'handoff'); assert.equal(r.confirmation, 'not-dispatched')
})

test('an affirmative tool reply is insufficient without native pre-write and delivery evidence', async () => {
  const f = fixture()
  f.bridge.status = async () => ({ ...lease, events: [{ kind: 'arm', windowId: '123' }] })
  const r = await f.start()
  assert.equal(r.outcome, 'unknown'); assert.equal(r.reason, 'NATIVE_EVIDENCE_MISMATCH')
  assert.equal(r.writes, 1); assert.ok(!f.events.includes('invoke'))
})

test('guard setup reports a bounded native failure without leaking request details', async () => {
  const f = fixture()
  f.bridge.arm = async () => { throw Object.assign(new Error('PRIVATE'), { code: 'STALE_SNAPSHOT' }) }
  const r = await f.start()
  assert.equal(r.phase, 'arm'); assert.equal(r.reason, 'STALE_SNAPSHOT')
  assert.equal(r.writes, 0); assert.ok(!JSON.stringify(r).includes('PRIVATE'))
})
