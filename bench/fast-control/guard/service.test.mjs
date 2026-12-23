import test from 'node:test'
import assert from 'node:assert/strict'
import { installFastControlGuard } from '../../../fast-control/guard/service.mjs'

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor

function harness({ toolResultsObserved = true, cuaImpl } = {}) {
  const agent = { id: 'unit-agent', ctx: {} }
  const listeners = new Map()
  const guards = []
  const innerCalls = []
  const tools = {
    guard: fn => { guards.push(fn); return () => {} },
    execute: async ({ calls }) => {
      const out = []
      for (const call of calls) {
        const args = JSON.parse(call.arguments)
        const markers = []
        const fakeTools = {
          cua: async req => {
            innerCalls.push(req)
            const exec = { rootCallId: call.id, callId: call.id + '-sub-' + innerCalls.length, name: 'cua', arguments: req, agent }
            for (const g of guards) {
              const veto = g(exec)
              if (veto) throw Object.assign(new Error(veto.reason), { code: veto.info?.code })
            }
            try {
              const r = await cuaImpl(req)
              if (toolResultsObserved) for (const fn of listeners.get('tools/result') ?? []) fn(exec, { isError: false, value: r })
              return r
            } catch (err) {
              if (toolResultsObserved) for (const fn of listeners.get('tools/result') ?? []) fn(exec, { isError: true, error: { message: err.message, info: { code: err.code } } })
              throw err
            }
          },
        }
        try {
          await new AsyncFunction('tools', 'inspect', 'console', args.code)(fakeTools, x => markers.push(String(x)), { log: x => markers.push(String(x)) })
          out.push({ callId: call.id, result: { isError: false, value: { logs: markers } } })
        } catch (e) {
          out.push({ callId: call.id, result: { isError: true, error: { message: e.message, info: { code: 'ABORTED' } } } })
        }
      }
      return { results: out }
    },
  }
  const bridge = {
    arm: async ({ appHandle, windowId }) => ({ guardId: '00000000-0000-4000-8000-000000000001', appHandle, windowId, active: true, stopped: false, stopReason: null, stopCategory: null, actorKind: null, armedAtMs: Date.now(), deadlineMs: Date.now() + 20000, baselineForegroundRoot: 101, events: [] }),
    status: async () => ({ guardId: '00000000-0000-4000-8000-000000000001', appHandle: 'appB', windowId: '202', active: true, stopped: false, stopReason: null, stopCategory: null, actorKind: null, armedAtMs: Date.now(), deadlineMs: Date.now() + 20000, baselineForegroundRoot: 101, events: [] }),
    cancel: async () => ({ stopped: false }),
    disarm: async () => ({ guardId: '00000000-0000-4000-8000-000000000001', appHandle: 'appB', windowId: '202', active: false, stopped: false, stopReason: null, stopCategory: null, actorKind: null, armedAtMs: 1, deadlineMs: 2, baselineForegroundRoot: 101, events: [{ seq: 1, atMs: 1, kind: 'arm', windowId: '202', detail: 'x', actorKind: 'system' }] }),
  }
  const ctx = {
    get: name => (name === 'tools' ? tools : name === 'agents' ? { get: id => (id === agent.id ? agent : undefined), list: () => [agent] } : undefined),
    on: (evt, fn) => { const arr = listeners.get(evt) ?? []; arr.push(fn); listeners.set(evt, arr); return () => {} },
    provide: () => {},
    effect: fn => fn(),
  }
  return { agent, svc: installFastControlGuard(ctx, { enabled: true, nativeBridge: bridge }), innerCalls, listeners, guards }
}

const validInput = (agent, extra) => ({
  taskId: 'unit-task-1', optIn: { enabled: true, source: 'explicit-task-optin' },
  appHandle: 'appB', windowId: '202', agent,
  steps: [
    { method: 'setValue', params: { elementId: '1/2/101', value: 'HELLO' }, verifyContains: 'HELLO' },
    { method: 'typeText', params: { text: 'TWO_05' }, verifyContains: 'TWO_05' },
  ],
  ...extra,
})

test('默认关闭：enabled=false 零调用拒绝 FAST_GUARD_DISABLED 且不注册任何钩子/监听', async () => {
  let provided = null
  const onCalls = []
  const guardCalls = []
  const tools = { guard: fn => { guardCalls.push(fn); return () => {} }, execute: async () => ({ results: [] }) }
  const svc = installFastControlGuard({
    get: name => (name === 'tools' ? tools : undefined),
    on: (evt, fn) => { onCalls.push(evt); return () => {} },
    provide: (name, value) => { if (name === 'cuaFastGuard') provided = value },
    effect: fn => fn(),
  }, { enabled: false, nativeBridge: null })
  const r = await svc.runTwoStep(validInput({ id: 'u' }, {}))
  assert.equal(r.stopReason, 'FAST_GUARD_DISABLED')
  assert.equal(r.outcome, 'not-executed')
  assert.equal(guardCalls.length, 0)
  assert.equal(onCalls.length, 0)
  assert.equal(provided, svc)
})

test('busy 首试明确未发、重试成功后终态为 verified-completed（不残留 input-busy）', async () => {
  let busyLeft = 1, text = ''
  const h = harness({
    cuaImpl: async ({ method, params }) => {
      if (method === 'getState') return { windowId: '202', snapshotId: 'snap-' + Math.random(), tree: '- [1/2/101] Edit value="' + text + '"' }
      if (method === 'listWindows') return [{ windowId: '202' }]
      if (method === 'setValue') {
        if (busyLeft > 0) { busyLeft--; const e = new Error('USER_ACTIVE: setValue was not performed. (busy)'); e.code = 'USER_ACTIVE'; throw e }
        text = params.value
        return { dispatched: true, foregroundChanged: false }
      }
      if (method === 'typeText') { text += params.text; return { dispatched: true, foregroundChanged: false } }
      return { dispatched: true, foregroundChanged: false }
    },
  })
  const r = await h.svc.runTwoStep(validInput(h.agent, { busyRetry: { maxRetries: 2, delayMs: 20 } }))
  assert.ok(r.steps?.[0], JSON.stringify({ outcome: r.outcome, stopReason: r.stopReason, summaryZh: r.summaryZh }))
  assert.equal(r.steps[0].attempts.length, 2)
  assert.equal(r.steps[0].attempts[0].errorCode, 'USER_ACTIVE')
  assert.equal(r.steps[0].attempts[0].dispatched, false)
  assert.equal(r.stopReason, null)
  assert.equal(r.outcome, 'verified-completed')
  assert.equal(r.businessDispatchedCount, 2)
})

test('tools/result 钩子未观测到程序内调用时降级，绝不报 verified-completed', async () => {
  let text = ''
  const h = harness({
    toolResultsObserved: false,
    cuaImpl: async ({ method, params }) => {
      if (method === 'getState') return { windowId: '202', snapshotId: 'snap-' + Math.random(), tree: '- [1/2/101] Edit value="' + text + '"' }
      if (method === 'listWindows') return [{ windowId: '202' }]
      if (method === 'setValue') text = params.value
      if (method === 'typeText') text += params.text
      return { dispatched: true, foregroundChanged: false }
    },
  })
  const r = await h.svc.runTwoStep(validInput(h.agent))
  assert.equal(r.guardHookCoverageOk, false, JSON.stringify({ outcome: r.outcome, stop: r.stopReason, summaryZh: r.summaryZh, stepsLen: r.steps?.length, rawKeys: Object.keys(r) }))
  assert.notEqual(r.outcome, 'verified-completed')
})

const makeStatefulHarness = ({ setValueReply, prefill = '' } = {}) => {
  let text = prefill
  const h = harness({
    cuaImpl: async ({ method, params }) => {
      if (method === 'getState') return { windowId: '202', snapshotId: 'snap-' + Math.random(), tree: '- [1/2/101] Edit value="' + text + '"' }
      if (method === 'listWindows') return [{ windowId: '202' }]
      if (method === 'setValue') {
        text = params.value
        return setValueReply ? setValueReply(params) : { dispatched: true, foregroundChanged: false }
      }
      if (method === 'typeText') { text += params.text; return { dispatched: true, foregroundChanged: false } }
      return { dispatched: true, foregroundChanged: false }
    },
  })
  return { ...h, businessCalls: () => h.innerCalls.filter(c => ['setValue', 'invoke', 'typeText', 'pressKey'].includes(c.method)) }
}

test('验证证据非本轮新增：fresh 树已含 verifyContains 时业务零派发并拒绝', async () => {
  const h = makeStatefulHarness({ prefill: 'HELLO' })
  const r = await h.svc.runTwoStep(validInput(h.agent))
  assert.equal(r.outcome, 'not-executed', JSON.stringify({ outcome: r.outcome, stop: r.stopReason }))
  assert.equal(r.businessDispatchedCount, 0)
  assert.equal(r.stopReason, 'VERIFICATION_PREEXISTING', JSON.stringify(r.steps))
  assert.equal(h.businessCalls().length, 0)
  assert.equal(r.steps[1].attempts.length, 0)
})

for (const replyCase of [{ label: '缺失 foregroundChanged', reply: { dispatched: true } }, { label: 'foregroundChanged=null', reply: { dispatched: true, foregroundChanged: null } }]) {
  test('未知前台信号（' + replyCase.label + '）不得当成功，第2步不派发', async () => {
    const h = makeStatefulHarness({ setValueReply: () => replyCase.reply })
    const r = await h.svc.runTwoStep(validInput(h.agent))
    assert.notEqual(r.outcome, 'verified-completed')
    assert.equal(r.lastVerifiedStep, 0)
    assert.equal(r.stopReason, 'foreground-unknown', JSON.stringify({ stop: r.stopReason, cat: r.stopCategory, steps: r.steps }))
    assert.equal(r.stopCategory, 'foreground-unknown')
    assert.equal(r.outcome, 'yielded')
    assert.equal(h.businessCalls().length, 1, '只允许第1步一次业务调用，第2步不得发出')
  })
}

test('BUSY 错误码前缀但无明确未发证据：禁止重试且按结果未知处理', async () => {
  let calls = 0
  const h = harness({
    cuaImpl: async ({ method }) => {
      if (method === 'getState') return { windowId: '202', snapshotId: 's' + Math.random(), tree: '- [1/2/101] Edit value=""' }
      if (method === 'listWindows') return [{ windowId: '202' }]
      calls++
      throw new Error('USER_ACTIVE: state uncertain after pipe hiccup')
    },
  })
  const r = await h.svc.runTwoStep(validInput(h.agent, { busyRetry: { maxRetries: 4, delayMs: 20 } }))
  assert.equal(calls, 1, '未明确未发不得重发业务动作')
  assert.equal(r.steps[0].attempts.length, 1)
  assert.equal(r.steps[0].attempts[0].dispatched, null)
  assert.equal(r.outcome, 'dispatched-unknown', JSON.stringify({ outcome: r.outcome, stop: r.stopReason }))
  assert.ok(!r.notExecutedSteps.includes(1))
  assert.equal(r.businessDispatchedCount, 0)
})

test('错误正文仅提到 USER_ACTIVE 字样而非前缀准入码：不重试并标结果未知', async () => {
  let calls = 0
  const h = harness({
    cuaImpl: async ({ method }) => {
      if (method === 'getState') return { windowId: '202', snapshotId: 's' + Math.random(), tree: '- [1/2/101] Edit value=""' }
      if (method === 'listWindows') return [{ windowId: '202' }]
      calls++
      throw new Error('transport failed after mention of USER_ACTIVE in remote log')
    },
  })
  const r = await h.svc.runTwoStep(validInput(h.agent, { busyRetry: { maxRetries: 3, delayMs: 20 } }))
  assert.equal(calls, 1)
  assert.equal(r.steps[0].attempts[0].dispatched, null)
  assert.equal(r.outcome, 'dispatched-unknown', JSON.stringify({ outcome: r.outcome, stop: r.stopReason }))
})
