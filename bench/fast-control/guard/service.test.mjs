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
  return { agent, svc: installFastControlGuard(ctx, { enabled: true, nativeBridge: bridge }), innerCalls }
}

const validInput = (agent, extra) => ({
  taskId: 'unit-task-1', optIn: { enabled: true, source: 'explicit-task-optin' },
  appHandle: 'appB', windowId: '202', agent,
  steps: [
    { method: 'setValue', params: { elementId: '1/2/101', value: 'HELLO' }, verifyContains: 'HELLO' },
    { method: 'pressKey', params: { key: 'Enter' } },
  ],
  ...extra,
})

test('默认关闭：enabled=false 零调用拒绝 FAST_GUARD_DISABLED', async () => {
  const svc = installFastControlGuard({ get: () => ({ execute: async () => ({ results: [] }) }), on: () => () => {}, provide: () => {}, effect: fn => fn() }, { enabled: false, nativeBridge: null, provideService: false })
  const r = await svc.runTwoStep(validInput({ id: 'u' }, {}))
  assert.equal(r.stopReason, 'FAST_GUARD_DISABLED')
  assert.equal(r.outcome, 'not-executed')
})

test('busy 首试明确未发、重试成功后终态为 verified-completed（不残留 input-busy）', async () => {
  let busyLeft = 1, text = ''
  const h = harness({
    cuaImpl: async ({ method, params }) => {
      if (method === 'getState') return { windowId: '202', snapshotId: 'snap-' + Math.random(), tree: '- [1/2/101] Edit value="' + text + '"' }
      if (method === 'listWindows') return [{ windowId: '202' }]
      if (method === 'setValue') {
        if (busyLeft > 0) { busyLeft--; const e = new Error('USER_ACTIVE: busy'); e.code = 'USER_ACTIVE'; throw e }
        text = params.value
        return { dispatched: true, foregroundChanged: false }
      }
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
      return { dispatched: true, foregroundChanged: false }
    },
  })
  const r = await h.svc.runTwoStep(validInput(h.agent))
  assert.equal(r.guardHookCoverageOk, false, JSON.stringify({ outcome: r.outcome, stop: r.stopReason, summaryZh: r.summaryZh, stepsLen: r.steps?.length, rawKeys: Object.keys(r) }))
  assert.notEqual(r.outcome, 'verified-completed')
})
