import test from 'node:test'
import assert from 'node:assert/strict'
import { createFormRunner } from '../../../fast-control/forms/task.mjs'
import { trials, checkReceipt } from '../accept031/receipt.mjs'
import { windowFixture } from '../forms-host/window.mjs'
import { openReplay } from '../model-route/kimi-replay.mjs'

test('F+: the bound route closing on a non-choice preserves the cause and never writes', async t => {
  for (const [reason, respond] of [
    ['MODEL_REQUEST_FAILED', () => { throw new Error('synthetic POST failure') }],
    ['MODEL_HANDOFF', () => ({ action: 'handoff' })],
    ['MODEL_STOP', () => ({ action: 'stop' })],
    ['MODEL_INVALID_OUTPUT', () => ({ action: 'choose', candidateId: 'expired' })],
  ]) {
    const replay = openReplay({ respond })
    t.after(replay.close)
    const trial = trials('terminal')[1]
    trial.request.args.taskId = replay.task.taskId
    const win = windowFixture(trial.request)
    const run = createFormRunner({ bridge: win.bridge, models: () => replay.manager,
      bind: () => (method, params) => win.receive({ method, params }) })
    const result = await run(trial.request.args, replay.task)
    assert.deepEqual([result.outcome, result.reason, result.modelCalls], ['handoff', reason, 1])
    assert.equal(result.choices, undefined)
    assert.equal(result.guardDisarmed, true)
    assert.deepEqual(win.sample.received.writes, [])
    assert.equal((await run(trial.request.args, replay.task)).reason, 'TASK_REPLAY')
    assert.deepEqual([replay.posts.length, replay.fallback()], [1, 0])
  }
})

function fixture(branches = 0, manager, lateWrite, change) {
  const trial = trials('local').find(t => t.request.scenario === 'normal' && t.branches === branches)
  const win = windowFixture({ ...trial.request, lateWrite })
  if (change) disturbReadback(win, lateWrite, change)
  const exec = { agent: { id: 'actor' }, signal: win.controller.signal }
  const run = createFormRunner({
    bridge: win.bridge, models: () => manager, bind: () => (method, params) => win.receive({ method, params }),
  })
  return Object.assign(win, { trial, start: () => run(trial.request.args, exec) })
}

// Corrupt an independently recorded view, without changing the receiving window.
function disturbReadback(win, write, change) {
  const receive = win.receive
  let previous, frame = 0
  win.receive = request => {
    const state = receive(request)
    if (request.method !== 'getState') return state
    const { writes, confirmations } = win.sample.received
    if (writes.length === write && !confirmations.length) {
      change(state, ++frame, previous)
    } else {
      previous = state
    }
    return state
  }
}

test('F+: cancellation during release preserves the receipt, not verified status or advice', async () => {
  const win = fixture(2, assistant())
  const disarm = win.bridge.disarm
  win.bridge.disarm = async () => {
    const end = disarm()
    win.controller.abort()
    return end
  }
  const result = await win.start()
  assert.deepEqual([result.outcome, result.reason], ['cancelled', 'CANCELLED'])
  assert.equal(result.guardDisarmed, true)
  assert.equal(result.choices, undefined)
  assert.equal(result.confirmation, 'verified')
  checkReceipt(win.trial, win.sample.received)
  assert.equal((await win.start()).reason, 'TASK_REPLAY')
  assert.equal(win.sample.received.confirmations.length, 1)
})

test('F+: one unchanged readback after a delivered edit needs only one more observation, never another write', async () => {
  for (const write of [1, 2, 3]) {
    const win = fixture(0, undefined, write)
    const r = await win.start()
    assert.equal(r.outcome, 'verified', JSON.stringify(r))
    assert.deepEqual([r.observations, r.writes, r.verifiedSteps, r.modelCalls, r.guardDisarmed], [7, 4, 4, 0, true])
    checkReceipt(win.trial, win.sample.received)
    assert.equal((await win.start()).reason, 'TASK_REPLAY')
  }
})

function assistant() {
  const calls = []
  const session = {
    isAuthorized: () => true,
    judge(input) {
      calls.push(input)
      const candidateIndex = input.candidates[0].role === 'Edit' ? 0 : 1
      return { outcome: 'proposal', proposal: { kind: 'choose', candidateIndex } }
    },
    audit: () => calls.map(() => ({ dedicatedRequests: 1 })),
    close() {},
  }
  return { calls, session, authorizeTask: () => ({ ok: true, grant: { permissionId: 'offline' } }), startTask: () => session }
}

test('F+: only verified decisions report the actual candidate indexes, without another judgment for lag', async () => {
  for (const branches of [0, 1, 2]) {
    const manager = assistant()
    const win = fixture(branches, manager, 1)
    win.trial.request.args.route = 'kimi-coding/k3.2-flash'
    const r = await win.start()
    assert.equal(r.outcome, 'verified', JSON.stringify(r))
    assert.deepEqual([r.observations, r.modelCalls, manager.calls.length], [7 + branches, branches, branches])
    assert.deepEqual(r.choices, [undefined, { field: 0 }, { field: 0, confirm: 1 }][branches])
    assert.ok(!JSON.stringify(r).includes('PRIVATE_TREE'))
    checkReceipt(win.trial, win.sample.received)
  }
})

test('F+: absent service and refused authorization stop before any side effect with distinct reasons', async () => {
  const denied = code => ({ authorizeTask: () => ({ ok: false, code }) })
  for (const [manager, reason] of [
    [undefined, 'SUBSCRIPTION_UNAVAILABLE'],
    [denied('SUBSCRIPTION_UNAVAILABLE'), 'SUBSCRIPTION_UNAVAILABLE'],
    [denied('TASK_NOT_AUTHORIZED'), 'MODEL_NOT_AUTHORIZED'],
    [denied('UNTRUSTED_CODE'), 'MODEL_NOT_AUTHORIZED'],
  ]) {
    const win = fixture(1, manager)
    const r = await win.start()
    assert.deepEqual([r.outcome, r.reason, r.modelCalls, r.writes, r.guardDisarmed], ['handoff', reason, 0, 0, true])
    assert.deepEqual(win.sample.received.writes, [])
    assert.deepEqual(win.sample.received.confirmations, [])
    assert.equal((await win.start()).reason, 'TASK_REPLAY')
  }
})

test('F+: service unavailable at judgment is reported without switching routes or repeating the task', async () => {
  const manager = assistant()
  let attempts = 0
  manager.session.judge = () => {
    attempts++
    return { outcome: 'refused', code: 'SUBSCRIPTION_UNAVAILABLE' }
  }
  manager.session.audit = () => [{ dedicatedRequests: 0 }]
  const win = fixture(1, manager)
  const r = await win.start()
  assert.deepEqual([r.outcome, r.reason, r.modelCalls, r.writes], ['handoff', 'SUBSCRIPTION_UNAVAILABLE', 0, 0])
  assert.equal((await win.start()).reason, 'TASK_REPLAY')
  assert.equal(attempts, 1)
})

test('F+: an unobserved request count stays unknown even alongside a counted request', async () => {
  const manager = assistant()
  manager.session.audit = () => [{ dedicatedRequests: null }, { dedicatedRequests: 1 }]
  const win = fixture(2, manager)
  const r = await win.start()
  assert.equal(r.outcome, 'verified')
  assert.equal(r.modelCalls, null)
  assert.deepEqual(r.decisions.map(d => d.requests), [null, 1])
  checkReceipt(win.trial, win.sample.received)
})

test('F+: a second unchanged observation is still an unverified write, not permission to poll or replay', async () => {
  const win = fixture(0, undefined, 1, (view, frame, before) => { view.tree = before.tree })
  const r = await win.start()
  assert.deepEqual([r.outcome, r.reason, r.observations, r.writes], ['unknown', 'VALUE_MISMATCH', 4, 1])
  assert.equal(win.sample.received.writes.length, 1)
  assert.deepEqual(win.sample.received.confirmations, [])
  assert.equal((await win.start()).reason, 'TASK_REPLAY')
})

test('F+: both frames still require fresh identity, correct values, an intact plan and no premature receipt', async () => {
  for (const frame of [1, 2]) {
    for (const change of [
      (s, before) => { s.snapshotId = before.snapshotId },
      s => { s.truncated = true },
      s => { s.tree = s.tree.replace('42/21', '42/91') },
      s => { s.tree = s.tree.replace(/"备注" = "[^"]*"/, '"备注" = "other"') },
      s => { s.tree = s.tree.replace(/"编号" = "[^"]*"/, '"编号" = "other"') },
      s => { s.tree = s.tree.replace('"标题" = ""', '"标题" = "other"') },
      s => { s.tree = s.tree.replace('42/30', '42/99') },
      (s, before, args) => { s.tree = s.tree.replace('"ready"', JSON.stringify(args.receipt)) },
    ]) {
      const win = fixture(0, undefined, 2, (s, n, before) => { if (n === frame) change(s, before, win.trial.request.args) })
      const r = await win.start()
      assert.notEqual(r.outcome, 'verified', String(change))
      assert.deepEqual([r.observations, r.writes, r.guardDisarmed], [3 + frame, 2, true], String(change))
      assert.equal(win.sample.received.writes.length, 2)
      assert.deepEqual(win.sample.received.confirmations, [])
    }
  }
})

test('F+: rejection, lost reply or missing delivery proof cannot enter the extra read path', async () => {
  for (const reason of ['DISPATCH_DENIED', 'OPERATION_FAILED', 'UNCONFIRMED_WRITE', 'NATIVE_EVIDENCE_MISMATCH']) {
    const win = fixture()
    const receive = win.receive, status = win.bridge.status
    win.receive = request => {
      if (request.method !== 'setValue') return receive(request)
      if (reason === 'DISPATCH_DENIED') throw Object.assign(new Error('denied'), { dispatched: false })
      const reply = receive(request)
      if (reason === 'OPERATION_FAILED') throw new Error('reply lost')
      if (reason === 'UNCONFIRMED_WRITE') return { ...reply, foregroundChanged: true }
      win.bridge.status = () => ({ ...status(), events: [] })
      return reply
    }
    const r = await win.start()
    assert.deepEqual([r.reason, r.observations, r.writes, r.verifiedSteps], [reason, 2, 1, 0])
    assert.deepEqual(win.sample.received.confirmations, [])
    assert.equal((await win.start()).reason, 'TASK_REPLAY')
  }
})

test('F+: cancellation, takeover or revoked advice stops before the additional read', async () => {
  for (const reason of ['CANCELLED', 'GUARD_STOPPED', 'MODEL_REVOKED']) {
    const manager = assistant()
    const win = fixture(2, manager, 1, () => {
      if (reason === 'CANCELLED') win.controller.abort()
      if (reason === 'GUARD_STOPPED') win.bridge.status = () => ({ stopped: true })
      if (reason === 'MODEL_REVOKED') manager.session.isAuthorized = () => false
    })
    const r = await win.start()
    assert.deepEqual([r.outcome, r.reason, r.observations, r.writes, r.guardDisarmed], ['unknown', reason, 4, 1, true])
    assert.equal(manager.calls.length, 1)
    assert.equal(r.choices, undefined)
    assert.deepEqual(win.sample.received.confirmations, [])
    assert.equal((await win.start()).reason, 'TASK_REPLAY')
  }
})

test('F+: even successful delivery does not publish choices on failed cleanup', async () => {
  for (const reason of ['MODEL_CLEANUP_FAILED', 'UNSAFE_FINAL_STATE']) {
    const manager = assistant()
    const win = fixture(2, manager)
    const disarm = win.bridge.disarm
    if (reason === 'MODEL_CLEANUP_FAILED') manager.session.close = () => { throw new Error('failed') }
    else win.bridge.disarm = () => ({ ...disarm(), stopped: true })
    const r = await win.start()
    assert.deepEqual([r.outcome, r.reason, r.choices], ['handoff', reason, undefined])
    checkReceipt(win.trial, win.sample.received)
    assert.equal((await win.start()).reason, 'TASK_REPLAY')
  }
})

test('F+: a missing route is not inferred from an available service', async () => {
  const manager = assistant()
  const win = fixture(2, manager)
  delete win.trial.request.args.route
  const r = await win.start()
  assert.deepEqual([r.outcome, r.reason, r.writes, manager.calls.length], ['handoff', 'MAIN_DECISION_REQUIRED', 0, 0])
  assert.equal(r.choices, undefined)
  assert.deepEqual(win.sample.received.writes, [])
})
