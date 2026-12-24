import test from 'node:test'
import assert from 'node:assert/strict'
import { installFastControlGuard } from '../../../fast-control/guard/service.mjs'

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
const GID = '00000000-0000-4000-8000-000000000001'
const TREE_EMPTY = '- [1/2/101] Edit valueWritable=true = ""\n- [1/2/102] Edit valueWritable=true = ""'

function harness({ toolResultsObserved = true, cuaImpl, bridgeHooks = {}, cuaPrograms, beforeBusiness } = {}) {
  const agent = { id: 'unit-agent', ctx: {} }
  const listeners = new Map()
  const guards = []
  const innerCalls = []
  const bodyCalls = []
  const provided = new Map()
  const values = { '1/2/101': '', '1/2/102': '', '1/2/103': '' }
  let bridgeSt = { guardId: GID, appHandle: 'appB', windowId: '202', active: true, stopped: false, stopReason: null, stopCategory: null, actorKind: null, armedAtMs: 1, deadlineMs: 9999999999999, baselineForegroundRoot: 101, events: [{ seq: 1, atMs: 1, kind: 'arm', windowId: '202', detail: 'x', actorKind: 'control' }] }
  const bridge = {
    arm: async ({ appHandle, windowId }) => { bridgeSt = { ...bridgeSt, guardId: GID, appHandle, windowId, active: true, stopped: false }; return { ...bridgeSt, armedAtMs: Date.now(), deadlineMs: Date.now() + 20000, baselineForegroundRoot: 101 } },
    status: bridgeHooks.status ?? (async () => ({ ...bridgeSt })),
    cancel: bridgeHooks.cancel ?? (async () => { bridgeSt = { ...bridgeSt, active: false, stopped: true, stopReason: bridgeSt.stopReason || 'cancelled' }; return { ...bridgeSt } }),
    disarm: bridgeHooks.disarm ?? (async ({ guardId }) => { const out = { ...bridgeSt, guardId: guardId ?? GID, active: false }; bridgeSt = { ...bridgeSt, active: false }; return out }),
  }
  const emitResult = (exec, r) => { for (const fn of listeners.get('tools/result') ?? []) fn(exec, r) }
  const tools = {
    guard: fn => { guards.push(fn); return () => {} },
    execute: async ({ calls }) => {
      const out = []
      for (const call of calls) {
        const args = JSON.parse(call.arguments)
        const markers = []
        let subSeq = 0
        const fakeTools = {
          cua: async req => {
            innerCalls.push(req)
            const exec = { rootCallId: call.id, callId: call.id + '-sub-' + (++subSeq), name: 'cua', arguments: req, agent }
            const failOut = (reason, infoCode) => {
              emitResult(exec, { isError: true, error: { message: reason, info: { code: infoCode } } })
              throw Object.assign(new Error(reason), { code: infoCode })
            }
            for (const fn of listeners.get('tools/pre-execute') ?? []) {
              const dec = await fn(exec, async () => ({ kind: 'allow' }))
              if (dec && dec.kind === 'deny') failOut(dec.reason, 'BATCH_GUARD_STOPPED')
            }
            for (const g of guards) {
              const veto = g(exec)
              if (veto) failOut(veto.reason, veto.info?.code ?? 'BATCH_GUARD_STOPPED')
            }
            try {
              if (req.method === 'setValue') { await beforeBusiness?.(req); bodyCalls.push(req) }
              const r = await cuaImpl(req, values, bridgeSt)
              if (toolResultsObserved) emitResult(exec, { isError: false, value: r })
              return r
            } catch (err) {
              if (toolResultsObserved) emitResult(exec, { isError: true, error: { message: err.message, info: { code: err.code } } })
              throw err
            }
          },
        }
        try {
          await new AsyncFunction('tools', 'inspect', 'console', args.code)(fakeTools, x => markers.push(String(x)), { log: x => markers.push(String(x)) })
          out.push({ callId: call.id, result: { isError: false, value: { logs: markers } } })
        } catch (e) {
          out.push({ callId: call.id, result: { isError: true, error: { message: e.message, info: { code: e.code || 'ABORTED' } } } })
        }
      }
      return { results: out }
    },
  }
  const ctx = {
    get: name => (name === 'tools' ? tools : name === 'agents' ? { list: () => [agent] } : name === 'cuaPrograms' ? cuaPrograms : undefined),
    on: (evt, fn) => { const arr = listeners.get(evt) ?? []; arr.push(fn); listeners.set(evt, arr); return () => {} },
    provide: (name, value) => { provided.set(name, value) },
    effect: fn => fn(),
  }
  return { agent, svc: installFastControlGuard(ctx, { enabled: true, nativeBridge: bridge, inFlightDrainMs: 60 }), innerCalls, bodyCalls, listeners, guards, provided }
}

const validInput = (agent, extra) => ({
  taskId: 'unit-task-1', optIn: { enabled: true, source: 'explicit-task-optin' },
  appHandle: 'appB', windowId: '202', agent,
  steps: [
    { method: 'setValue', params: { elementId: '1/2/101', value: 'VAL_ONE_05' } },
    { method: 'setValue', params: { elementId: '1/2/102', value: 'VAL_TWO_05' } },
  ],
  ...extra,
})

const makeStateful = ({ setValueReply, prefill = {}, treeHook, stateFlags, statusReply, onStatus, statusDelayMs } = {}) => {
  const store = { '1/2/101': '', '1/2/102': '', '1/2/103': '', ...prefill }
  const h = harness({
    bridgeHooks: statusReply !== undefined || onStatus || statusDelayMs ? {
      status: async () => {
        const base = { guardId: GID, appHandle: 'appB', windowId: '202', active: true, stopped: false, stopReason: null, stopCategory: null, actorKind: null, armedAtMs: 1, deadlineMs: Date.now() + 20000, baselineForegroundRoot: 101, events: [] }
        if (statusDelayMs) await new Promise(r => setTimeout(r, statusDelayMs))
        if (onStatus) onStatus()
        return statusReply === null ? null : { ...base, ...statusReply }
      },
    } : {},
    cuaImpl: async ({ method, params }) => {
      if (method === 'getState') {
        let tree = '- [1/2/101] Edit valueWritable=true = "' + store['1/2/101'] + '"\n- [1/2/102] Edit valueWritable=true = "' + store['1/2/102'] + '"\n- [1/2/103] Status = "' + store['1/2/103'] + '"'
        if (treeHook) tree = treeHook(tree)
        return { appHandle: 'appB', windowId: '202', truncated: false, hasUnreadableElements: false, snapshotId: 'snap-' + Math.random(), tree, ...stateFlags?.() }
      }
      if (method === 'listWindows') return [{ windowId: '202' }]
      if (method === 'setValue') {
        if (setValueReply) return setValueReply(params, store)
        store[params.elementId] = params.value
        return { dispatched: true, foregroundChanged: false }
      }
      return { dispatched: true, foregroundChanged: false }
    },
  })
  return { ...h, store, businessCalls: () => h.bodyCalls.filter(c => c.method === 'setValue') }
}

test('生产禁用与离线显式入口：enabled=false 零钩子零服务挂载；enabled=true 也不挂载 cuaFastGuard 服务', async () => {
  const onCalls = [], guardCalls = [], provided = new Map()
  const tools = { guard: fn => { guardCalls.push(fn); return () => {} }, execute: async () => ({ results: [] }) }
  const svc = installFastControlGuard({
    get: name => (name === 'tools' ? tools : undefined),
    on: (evt) => { onCalls.push(evt); return () => {} },
    provide: (name, value) => { provided.set(name, value) },
    effect: fn => fn(),
  }, { enabled: false })
  const r = await svc.runTwoStep(validInput({ id: 'u' }, {}))
  assert.equal(r.stopReason, 'FAST_GUARD_DISABLED'); assert.equal(r.outcome, 'not-executed')
  assert.equal(guardCalls.length, 0); assert.equal(onCalls.length, 0); assert.equal(provided.size, 0)
  const h = makeStateful({})
  assert.equal(h.provided.has('cuaFastGuard'), false)
})

test('两次连续填写只读四次树：预检、首次定位、复核兼定位、最终复核', async () => {
  const h = makeStateful()
  const r = await h.svc.runTwoStep(validInput(h.agent))
  assert.equal(r.outcome, 'verified-completed')
  assert.equal(h.innerCalls.filter(c => c.method === 'getState').length, 4)
  assert.equal(h.businessCalls()[1].params.snapshotId, r.treeReads[1].snapshotId)
})

test('不完整的回读不能证明第一步成功，更不能据此派发第二步', async () => {
  for (const flag of ['truncated', 'hasUnreadableElements']) {
    let reads = 0
    const h = makeStateful({ stateFlags: () => ({ [flag]: ++reads === 3 }) })
    const r = await h.svc.runTwoStep(validInput(h.agent))
    assert.equal(h.businessCalls().length, 1)
    assert.equal(r.lastVerifiedStep, 0)
  }
})

test('busy 首试明确未发、重试成功后终态 verified-completed，具体码保留', async () => {
  let busyLeft = 1
  const h = makeStateful({ setValueReply: (p, store) => {
    if (p.elementId === '1/2/101' && busyLeft > 0) { busyLeft--; const e = new Error('USER_ACTIVE: setValue was not performed.'); e.code = 'USER_ACTIVE'; throw e }
    store[p.elementId] = p.value
    return { dispatched: true, foregroundChanged: false }
  } })
  const r = await h.svc.runTwoStep(validInput(h.agent, { busyRetry: { maxRetries: 2, delayMs: 20 } }))
  assert.equal(r.outcome, 'verified-completed', JSON.stringify({ o: r.outcome, s: r.stopReason, bdc: r.businessDispatchedCount, pdc: r.programDispatchedCount, unk: r.unknownBusinessResults, inf: r.inFlightBusinessAtStop, cov: r.guardHookCoverageOk, conf: r.reconciliationConflicts, res: r.pipelineToolResults.map(x => [x.method, x.dispatched, x.isError]) }))
  assert.equal(r.steps[0].attempts.length, 2)
  assert.equal(r.steps[0].attempts[0].errorCode, 'USER_ACTIVE'); assert.equal(r.steps[0].attempts[0].dispatched, false)
  assert.equal(r.businessDispatchedCount, 2); assert.equal(r.programDispatchedCount, 2)
})

test('tools/result 未观测业务结果：不冒充 verified 或 not-executed，列在途/未知', async () => {
  let cur = ''
  const h = harness({
    toolResultsObserved: false,
    cuaImpl: async ({ method, params }) => {
      if (method === 'getState') return { appHandle: 'appB', windowId: '202', truncated: false, hasUnreadableElements: false, snapshotId: 's' + Math.random(), tree: '- [1/2/101] Edit valueWritable=true = "' + (params.elementId === '1/2/101' ? cur : '') + '"\n- [1/2/102] Edit valueWritable=true = ""' }
      if (method === 'listWindows') return [{ windowId: '202' }]
      if (method === 'setValue') cur = params.value
      return { dispatched: true, foregroundChanged: false }
    },
  })
  const r = await h.svc.runTwoStep(validInput(h.agent))
  assert.equal(r.guardHookCoverageOk, false)
  assert.equal(r.outcome, 'dispatched-unknown', JSON.stringify({ o: r.outcome, u: r.unknownBusinessResults }))
  assert.equal(r.inFlightBusinessAtStop, true)
  assert.deepEqual(r.notExecutedSteps, [])
})

test('单节点状态验证：全树别处含目标值但目标节点未变不算成功，且拒绝多义目标节点', async () => {
  const h = makeStateful({ setValueReply: (params, store) => { store['1/2/103'] = params.value; return { dispatched: true, foregroundChanged: false } } })
  const r = await h.svc.runTwoStep(validInput(h.agent))
  assert.notEqual(r.outcome, 'verified-completed'); assert.equal(r.lastVerifiedStep, 0)
  assert.equal(h.businessCalls().length, 1)

  const h2 = makeStateful({ treeHook: t => t + '\n- [1/2/101] Edit valueWritable=true = "dup"' })
  const r2 = await h2.svc.runTwoStep(validInput(h2.agent))
  assert.equal(h2.businessCalls().length, 0)
  assert.equal(r2.steps[0].attempts[0].errorCode, 'TARGET_NODE_AMBIGUOUS', JSON.stringify(r2.steps))
  assert.equal(r2.businessDispatchedCount, 0)
  assert.equal(r2.guardHookCoverageOk, true)
})

test('目标节点已有期望值判 VERIFICATION_PREEXISTING 且业务零派发', async () => {
  const h = makeStateful({ prefill: { '1/2/101': 'VAL_ONE_05' } })
  const r = await h.svc.runTwoStep(validInput(h.agent))
  assert.equal(r.outcome, 'not-executed', JSON.stringify({ o: r.outcome, s: r.stopReason }))
  assert.equal(r.stopReason, 'VERIFICATION_PREEXISTING'); assert.equal(h.businessCalls().length, 0)
})

for (const replyCase of [{ label: '缺失 foregroundChanged', reply: { dispatched: true } }, { label: 'foregroundChanged=null', reply: { dispatched: true, foregroundChanged: null } }]) {
  test('未知前台信号（' + replyCase.label + '）不当成功，第2步不派发', async () => {
    const h = makeStateful({ setValueReply: (p, store) => { store[p.elementId] = p.value; return replyCase.reply } })
    const r = await h.svc.runTwoStep(validInput(h.agent))
    assert.equal(r.outcome, 'yielded'); assert.equal(r.stopReason, 'foreground-unknown'); assert.equal(h.businessCalls().length, 1)
  })
}

test('业务回执缺 dispatched 布尔或 dispatched=null 记结果未知而非成功/未派发', async () => {
  for (const badReply of [{ foregroundChanged: false }, { dispatched: null, foregroundChanged: false }]) {
    const h = makeStateful({ setValueReply: () => badReply })
    const r = await h.svc.runTwoStep(validInput(h.agent))
    assert.equal(r.steps[0].attempts[0].dispatched, null, JSON.stringify(r.steps[0].attempts))
    assert.equal(r.outcome, 'dispatched-unknown', JSON.stringify({ o: r.outcome, u: r.unknownBusinessResults }))
    assert.ok(!r.notExecutedSteps.includes(1)); assert.ok(r.unknownOutcomeSteps.includes(1))
  }
})

test('BUSY 前缀但无明确未发证据：不重试、结果未知且保留 USER_ACTIVE 具体停因', async () => {
  let calls = 0
  const h = harness({ cuaImpl: async ({ method }) => {
    if (method === 'getState') return { appHandle: 'appB', windowId: '202', truncated: false, hasUnreadableElements: false, snapshotId: 's', tree: TREE_EMPTY }
    if (method === 'listWindows') return [{ windowId: '202' }]
    calls++; throw new Error('USER_ACTIVE: state uncertain after pipe hiccup')
  } })
  const r = await h.svc.runTwoStep(validInput(h.agent, { busyRetry: { maxRetries: 4, delayMs: 20 } }))
  assert.equal(calls, 1); assert.equal(r.steps[0].attempts[0].dispatched, null)
  assert.equal(r.outcome, 'dispatched-unknown'); assert.equal(r.stopReason, 'USER_ACTIVE')
  assert.ok(!r.notExecutedSteps.includes(1))
})

test('取消时业务结果未知优先于 cancelled 终态（dispatched-unknown），缺结果不算未派发', async () => {
  const ac = new AbortController()
  const h = harness({ cuaImpl: async ({ method }) => {
    if (method === 'getState') return { appHandle: 'appB', windowId: '202', truncated: false, hasUnreadableElements: false, snapshotId: 's', tree: TREE_EMPTY }
    if (method === 'listWindows') return [{ windowId: '202' }]
    ac.abort('user-cancel')
    const e = new Error('tool call aborted'); e.code = 'ABORTED'; throw e
  } })
  const r = await h.svc.runTwoStep(validInput(h.agent, { signal: ac.signal }))
  assert.equal(r.outcome, 'dispatched-unknown', JSON.stringify({ o: r.outcome, u: r.unknownBusinessResults, s: r.stopReason }))
  assert.ok(!r.notExecutedSteps.includes(1)); assert.ok(r.unknownOutcomeSteps.includes(1))
})

test('releaseInputs(agent) 无任务级所有权绝不调用，有宿主清理服务反例也只记录限制', async () => {
  let released = 0
  const cuaPrograms = { releaseInputs: async () => { released++ } }
  const h2 = harness({ cuaPrograms, cuaImpl: async ({ method }) => {
    if (method === 'getState') return { appHandle: 'appB', windowId: '202', truncated: false, hasUnreadableElements: false, snapshotId: 's', tree: TREE_EMPTY }
    if (method === 'listWindows') return [{ windowId: '202' }]
    return { dispatched: true, foregroundChanged: null }
  } })
  const r = await h2.svc.runTwoStep(validInput(h2.agent))
  assert.equal(r.outcome, 'yielded')
  assert.equal(released, 0)
  const rel = r.cleanup.find(c => c.kind === 'releaseInputs')
  assert.ok(rel && rel.attempted === false, JSON.stringify(r.cleanup))
})

test('pre-execute bridge.status 租约核验：active=false、guardId/appHandle/windowId 不符一律原生前拒绝', async () => {
  for (const bad of [
    { active: false, stopped: false },
    { active: true, stopped: false, guardId: '11111111-1111-4111-8111-111111111111' },
    { active: true, stopped: false, appHandle: 'wrongApp' },
    { active: true, stopped: false, windowId: '999' },
    null,
  ]) {
    const hh = makeStateful({ statusReply: bad })
    const r = await hh.svc.runTwoStep(validInput(hh.agent))
    assert.equal(hh.businessCalls().length, 0, JSON.stringify({ bad, r: r.steps }))
    assert.notEqual(r.outcome, 'verified-completed')
    assert.equal(r.businessDispatchedCount, 0)
  }
})

test('bridge.status await 期间外部取消：返回后重查信号并在原生前拒绝，零业务派发', async () => {
  const ac = new AbortController()
  const hh = makeStateful({ statusReply: { active: true }, statusDelayMs: 80 })
  const p = hh.svc.runTwoStep(validInput(hh.agent, { signal: ac.signal }))
  setTimeout(() => ac.abort('cancel-during-status'), 20)
  const r = await p
  assert.equal(hh.businessCalls().length, 0)
  assert.equal(r.outcome, 'cancelled', JSON.stringify({ o: r.outcome, s: r.stopReason }))
  assert.equal(r.businessDispatchedCount, 0)
})

test('bridge.status 后本地 deadline 保留 TASK_DEADLINE_EXCEEDED 具体停因和 deadline 类别', async () => {
  const origNow = Date.now
  let shift = 0
  Date.now = () => origNow() + shift
  try {
    const hh = makeStateful({ statusReply: { active: true }, onStatus: () => { shift = 5000 } })
    const r = await hh.svc.runTwoStep(validInput(hh.agent, { deadlineMs: 1000 }))
    assert.equal(hh.businessCalls().length, 0)
    assert.equal(r.stopReason, 'TASK_DEADLINE_EXCEEDED', JSON.stringify({ s: r.stopReason, steps: r.steps }))
    assert.equal(r.stopCategory, 'deadline')
  } finally { Date.now = origNow }
})
test('disarm 最终快照同 guardId 错 windowId/错 appHandle/缺字段不算清理确认，也不采信其 stopReason/events', async () => {
  for (const badPatch of [
    { windowId: '999', stopped: true, stopReason: 'user-takeover', stopCategory: 'takeover', events: [{ seq: 99, atMs: 1, kind: 'stop', windowId: '999', detail: 'forged', actorKind: 'external-input' }] },
    { appHandle: 'appOther' },
    { windowId: undefined },
    { appHandle: undefined },
  ]) {
    const store = { '1/2/101': '', '1/2/102': '' }
    const h = harness({
      bridgeHooks: {
        disarm: async ({ guardId }) => ({ guardId, appHandle: 'appB', windowId: '202', active: false, stopped: false, removed: true, ...badPatch }),
      },
      cuaImpl: async ({ method, params }) => {
        if (method === 'getState') return { appHandle: 'appB', windowId: '202', truncated: false, hasUnreadableElements: false, snapshotId: 's' + Math.random(), tree: '- [1/2/101] Edit valueWritable=true = "' + store['1/2/101'] + '"\n- [1/2/102] Edit valueWritable=true = "' + store['1/2/102'] + '"' }
        if (method === 'listWindows') return [{ windowId: '202' }]
        if (method === 'setValue') store[params.elementId] = params.value
        return { dispatched: true, foregroundChanged: false }
      },
    })
    const r = await h.svc.runTwoStep(validInput(h.agent))
    assert.equal(r.guardDisarmed, false, JSON.stringify(badPatch))
    assert.equal(r.cleanupConfirmed, false)
    assert.notEqual(r.outcome, 'verified-completed')
    assert.equal(r.disarmError, 'GUARD_LEASE_MISMATCH', JSON.stringify({ e: r.disarmError, badPatch }))
    assert.notEqual(r.stopReason, 'user-takeover', '不得采信错绑定 disarm 快照中的伪造 stopReason')
    if (r.nativeGuard) assert.equal(r.nativeGuard.windowId, '202', 'nativeGuard 不得来自错窗口 disarm 快照')
  }
})

test('disarm 超时/异常或错配时不得报 verified-completed：保留已确认步数、标清理未确认、禁重放且不记异常全文', async () => {
  const SENSITIVE = 'C:\\Users\\PrivateSecretName\\secret-doc.txt'
  const cases = [
    async () => { throw Object.assign(new Error('NATIVE_TIMEOUT: ' + SENSITIVE + ' at stack line'), { code: 'NATIVE_TIMEOUT' }) },
    async ({ guardId }) => ({ guardId: '11111111-1111-4111-8111-111111111111', active: false, stopped: false, removed: true, events: [] }),
    async ({ guardId }) => ({ guardId, active: true, stopped: false, events: [] }),
  ]
  for (const disarmFn of cases) {
    const store = { '1/2/101': '', '1/2/102': '' }
    let statusState = { guardId: GID, appHandle: 'appB', windowId: '202', active: true, stopped: false }
    const h = harness({
      bridgeHooks: { disarm: disarmFn },
      cuaImpl: async ({ method, params }) => {
        if (method === 'getState') return { appHandle: 'appB', windowId: '202', truncated: false, hasUnreadableElements: false, snapshotId: 's' + Math.random(), tree: '- [1/2/101] Edit valueWritable=true = "' + store['1/2/101'] + '"\n- [1/2/102] Edit valueWritable=true = "' + store['1/2/102'] + '"' }
        if (method === 'listWindows') return [{ windowId: '202' }]
        if (method === 'setValue') store[params.elementId] = params.value
        return { dispatched: true, foregroundChanged: false }
      },
    })
    void statusState
    const r = await h.svc.runTwoStep(validInput(h.agent))
    assert.notEqual(r.outcome, 'verified-completed', JSON.stringify({ o: r.outcome, d: r.disarmError }))
    assert.equal(r.outcome, 'needs-confirmation', JSON.stringify({ o: r.outcome, s: r.stopReason }))
    assert.deepEqual(r.completedSteps, [1, 2]); assert.equal(r.lastVerifiedStep, 2)
    assert.equal(r.guardDisarmed, false); assert.equal(r.cleanupConfirmed, false)
    assert.equal(r.replayCount, 0); assert.deepEqual(r.notExecutedSteps, [])
    assert.ok(r.cleanup.some(c => c.kind === 'guard-disarm' && c.ok === false))
    assert.equal(JSON.stringify(r).includes(SENSITIVE), false, '审计报告不得包含异常全文私有路径')
  }
})
