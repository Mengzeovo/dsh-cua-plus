import test from 'node:test'
import assert from 'node:assert/strict'
import { createModelRouteManager } from '../../../fast-control/model-route/index.mjs'

// 公开接缝（规格 Testing Decisions A「无动作判断」）：
// manager.startTask -> session.judge / revoke / cancel / close / audit。
// 外部边界观测：本地离线模型适配器实际收到的 prompt 派发（promptDispatches）。

function makeOfflineLlm({ models = {}, promptScript } = {}) {
  const promptDispatches = []
  const adapters = new Map()
  const makeAdapter = (provider) => ({
    async prepareCall(_provider, model) {
      const info = models[model] ?? { reasoning: { efforts: [{ id: 'low' }, { id: 'high' }], defaultEffort: 'low' } }
      return {
        model: { provider, id: model, name: model, ...info },
        stream: (options) => options._adapterDispatch ? options._adapterDispatch(options) : streamFor(options),
      }
    },
  })
  async function* streamFor(options) {
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: '{"action":"choose","candidateId":"' + options._testCandidateId + '"}' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const llm = {
    listProviders: () => [...adapters.keys()].map((id) => ({ id, name: id })),
    registerAdapter: (provider) => { adapters.set(provider, makeAdapter(provider)) },
    async prepareCall(config, signal) {
      const adapter = adapters.get(config.provider)
      if (!adapter) {
        const err = new Error('no adapter'); err.code = 'NO_ADAPTER'; throw err
      }
      signal?.throwIfAborted()
      const prepared = await adapter.prepareCall(config.provider, config.model, signal)
      const efforts = prepared.model.reasoning?.efforts?.map((e) => e.id) ?? []
      let cfg = { ...config }
      if (cfg.reasoningEffort !== undefined && !efforts.includes(cfg.reasoningEffort)) {
        const err = new Error('unsupported effort'); err.code = 'UNSUPPORTED_REASONING_EFFORT'; throw err
      }
      if (cfg.reasoningEffort === undefined && prepared.model.reasoning?.defaultEffort) {
        cfg.reasoningEffort = prepared.model.reasoning.defaultEffort
      }
      let dispatched = false
      return {
        config: cfg,
        stream: (options) => {
          if (dispatched) throw new Error('INVALID_PREPARED_CALL')
          dispatched = true
          for (const key of ['provider', 'model', 'reasoningEffort', 'maxTokens']) {
            if (options[key] !== cfg[key]) throw new Error('INVALID_PREPARED_CALL_MISMATCH')
          }
          promptDispatches.push(options)
          const script = promptScript ? promptScript(options, promptDispatches.length) : defaultReply(options)
          return script
        },
      }
    },
  }
  return { llm, promptDispatches, register: (p) => llm.registerAdapter(p) }
}

function defaultReply(options) {
  const userText = options.messages.at(-1).content.map((b) => b.text ?? '').join('')
  const payload = JSON.parse(userText)
  const first = payload.candidates[0].candidateId
  return (async function* () {
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: JSON.stringify({ action: 'choose', candidateId: first }) }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })()
}

const mainRoute = { provider: 'main-provider', model: 'main-model', reasoningEffort: 'high' }

function validGrant(overrides = {}) {
  return {
    enabled: true,
    permissionId: 'perm-test-001',
    permissionSource: 'user-explicit-task-optin',
    route: { provider: 'fast-local', model: 'flash-lite' },
    reasoningEffort: 'low',
    reasoningEfforts: ['low'],
    dataDestination: 'fast-local',
    maxInputBytes: 2048,
    maxOutputTokens: 120,
    timeoutMs: 1000,
    maxHistoryTurns: 2,
    ...overrides,
  }
}

function policyAllowing(routes) {
  return () => ({ status: 'authorized', routes, source: 'host:subagentModelSelection' })
}

test('获准任务在同一非主模型路线上完成两次判断并复用有界上下文，不改主模型路线', async () => {
  const host = makeOfflineLlm()
  host.register('fast-local')
  const mainBefore = { ...mainRoute }
  const manager = createModelRouteManager({ llm: host.llm }, { policyResolver: policyAllowing([{ provider: 'fast-local', model: 'flash-lite' }]) })
  const session = manager.startTask({ taskId: 'task-a', mainRoute, grant: validGrant() })

  const r1 = await session.judge({ subgoal: '选择下载按钮', candidates: [{ role: 'button', label: '下载甲' }, { role: 'button', label: '取消' }] })
  assert.equal(r1.outcome, 'proposal')
  assert.equal(r1.proposal.kind, 'choose')
  assert.equal(r1.proposal.candidateIndex, 0)
  assert.deepEqual(r1.route, { provider: 'fast-local', model: 'flash-lite', reasoningEffort: 'low' })

  const r2 = await session.judge({ subgoal: '选择确认按钮', candidates: [{ role: 'button', label: '确认下载' }] })
  assert.equal(r2.outcome, 'proposal')
  assert.equal(host.promptDispatches.length, 2)
  assert.equal(host.promptDispatches[0].tools, undefined)
  assert.equal(host.promptDispatches[1].tools, undefined)
  const secondPayload = JSON.parse(host.promptDispatches[1].messages[0].content[0].text)
  assert.equal(secondPayload.priorDecisions.length, 1)
  assert.equal(secondPayload.priorDecisions[0].choice, 'choose:0')
  assert.deepEqual(mainRoute, mainBefore)
  session.close()
  manager.close()
})

test('授权矩阵：关闭、未授权、策略禁用或未知、路线或档位不在许可内时零派发且不回落主模型', async () => {
  const allowed = [{ provider: 'fast-local', model: 'flash-lite' }]
  const cases = [
    { name: '功能关闭', grant: validGrant({ enabled: false }), policy: policyAllowing(allowed), code: 'FAST_ROUTE_DISABLED' },
    { name: '缺少 grant', grant: undefined, policy: policyAllowing(allowed), code: 'GRANT_MISSING' },
    { name: '宿主策略禁用', grant: validGrant(), policy: () => ({ status: 'disabled', source: 'host:subagentModelSelection' }), code: 'HOST_POLICY_DISABLED' },
    { name: '宿主策略未知', grant: validGrant(), policy: () => ({ status: 'unknown', source: 'host:subagentModelSelection' }), code: 'HOST_POLICY_UNKNOWN' },
    { name: '宿主策略抛错', grant: validGrant(), policy: () => { throw new Error('settings corrupt') }, code: 'HOST_POLICY_UNKNOWN' },
    { name: '路线不在宿主许可名单', grant: validGrant(), policy: policyAllowing([{ provider: 'fast-local', model: 'other-model' }]), code: 'ROUTE_NOT_ALLOWED_BY_POLICY' },
    { name: '档位超出任务许可', grant: validGrant({ reasoningEffort: 'high' }), policy: policyAllowing(allowed), code: 'EFFORT_NOT_ALLOWED' },
    { name: '档位不被模型支持', grant: validGrant({ reasoningEffort: 'medium', reasoningEfforts: ['low', 'medium'] }), policy: policyAllowing(allowed), code: 'EFFORT_UNSUPPORTED' },
    { name: '数据去向不符', grant: validGrant({ dataDestination: 'other-egress' }), policy: policyAllowing(allowed), code: 'DESTINATION_NOT_ALLOWED' },
    { name: '提供方未注册', grant: validGrant({ route: { provider: 'unregistered-provider', model: 'x' }, dataDestination: 'unregistered-provider' }), policy: policyAllowing([{ provider: 'unregistered-provider', model: 'x' }]), code: 'ROUTE_UNAVAILABLE' },
  ]
  for (const c of cases) {
    const host = makeOfflineLlm()
    host.register('fast-local')
    const localMain = { provider: 'main-provider', model: 'main-model' }
    const manager = createModelRouteManager({ llm: host.llm }, { policyResolver: c.policy })
    const session = manager.startTask({ taskId: 'task-auth', mainRoute: localMain, grant: c.grant })
    const res = await session.judge({ subgoal: '选一个', candidates: [{ role: 'button', label: '甲' }] })
    assert.equal(res.outcome, 'refused', c.name)
    assert.equal(res.code, c.code, c.name)
    assert.equal(host.promptDispatches.length, 0, c.name + ' 不得向额外模型发送数据')
    session.close()
    manager.close()
  }
})

test('默认宿主策略读取 subagentModelSelection：未挂载视为未知，关闭视为禁用，开启仅放行名单内路线', async () => {
  const mk = (svc) => {
    const host = makeOfflineLlm()
    host.register('fast-local')
    const ctxLike = { llm: host.llm, get: (k) => (k === 'subagentModelSelection' ? svc : undefined) }
    return { host, manager: createModelRouteManager(ctxLike, {}) }
  }
  const a = mk(undefined)
  const sa = a.manager.startTask({ taskId: 't1', mainRoute, grant: validGrant() })
  assert.deepEqual([(await sa.judge({ subgoal: 'x', candidates: [{ role: 'button', label: 'a' }] })).code], ['HOST_POLICY_UNKNOWN'])
  assert.equal(a.host.promptDispatches.length, 0)

  const b = mk({ allowedRoutes: () => undefined })
  const sb = b.manager.startTask({ taskId: 't2', mainRoute, grant: validGrant() })
  assert.equal((await sb.judge({ subgoal: 'x', candidates: [{ role: 'button', label: 'a' }] })).code, 'HOST_POLICY_DISABLED')
  assert.equal(b.host.promptDispatches.length, 0)

  const c = mk({ allowedRoutes: () => [{ provider: 'fast-local', model: 'flash-lite' }] })
  const sc = c.manager.startTask({ taskId: 't3', mainRoute, grant: validGrant() })
  assert.equal((await sc.judge({ subgoal: 'x', candidates: [{ role: 'button', label: 'a' }] })).outcome, 'proposal')
  assert.equal(c.host.promptDispatches.length, 1)
})

function textChunks(str, reason = { kind: 'stop' }) {
  return (async function* () {
    yield { type: 'block-start', index: 0, blockType: 'text' }
    if (str) yield { type: 'text-delta', index: 0, text: str }
    if (reason) yield { type: 'finish', reason }
  })()
}

test('结构化输出：接受 choose/stop/handoff，拒绝越界编号、额外动作字段、工具调用与截断流', async () => {
  const replies = [
    { text: '{"action":"stop"}', outcome: 'proposal', kind: 'stop' },
    { text: '{"action":"handoff","reasonCode":"login_required"}', outcome: 'proposal', kind: 'handoff', reasonCode: 'login_required' },
    { text: '{"action":"choose","candidateId":"STALE"}', outcome: 'invalid-output', code: 'CANDIDATE_OUT_OF_RANGE' },
    { text: '{"action":"choose","candidateId":"CURRENT","script":"click"}', outcome: 'invalid-output', code: 'INVALID_PROPOSAL_SCHEMA' },
    { text: '{"action":"click","candidateId":"CURRENT"}', outcome: 'invalid-output', code: 'INVALID_PROPOSAL_SCHEMA' },
    { text: '好的，我建议：{"action":"stop"}', outcome: 'invalid-output', code: 'INVALID_JSON' },
    { text: '{"action":"stop"}', reason: { kind: 'tool-calls' }, outcome: 'invalid-output', code: 'TOOL_USE_FORBIDDEN' },
    { text: '{"action":"st', reason: { kind: 'max-tokens' }, outcome: 'invalid-output', code: 'OUTPUT_TRUNCATED' },
    { text: '{"action":"stop"}', reason: null, outcome: 'invalid-output', code: 'STREAM_INCOMPLETE' },
  ]
  for (const r of replies) {
    let firstCandidateId
    const host = makeOfflineLlm({
      promptScript: (options, n) => {
        const p = JSON.parse(options.messages.at(-1).content[0].text)
        let txt = n === 1 ? JSON.stringify({ action: 'choose', candidateId: p.candidates[0].candidateId }) : r.text
        if (txt.includes('STALE')) txt = txt.replace('STALE', firstCandidateId)
        if (txt.includes('CURRENT')) txt = txt.replace('CURRENT', p.candidates[0].candidateId)
        return textChunks(txt, n === 1 || r.reason === undefined ? { kind: 'stop' } : r.reason)
      },
    })
    host.register('fast-local')
    const manager = createModelRouteManager({ llm: host.llm }, { policyResolver: policyAllowing([{ provider: 'fast-local', model: 'flash-lite' }]) })
    const session = manager.startTask({ taskId: 'task-out', mainRoute, grant: validGrant() })
    // 第一次先拿到一个合法的旧候选编号，第二次尝试复用旧编号或测试输出
    const warm = await session.judge({ subgoal: 'warm', candidates: [{ role: 'button', label: '按钮' }] })
    firstCandidateId = warm.proposal?.candidateId
    assert.ok(firstCandidateId, '预热判断应返回候选编号')
    const res = await session.judge({ subgoal: '选一个', candidates: [{ role: 'button', label: '当前按钮' }] })
    assert.equal(res.outcome, r.outcome, r.text)
    if (r.kind) assert.equal(res.proposal.kind, r.kind)
    if (r.reasonCode) assert.equal(res.proposal.reasonCode, r.reasonCode)
    if (r.code) assert.equal(res.code, r.code, r.text)
    manager.close()
  }
})

test('工具调用块与跨任务候选编号均不能变成有效建议', async () => {
  const host = makeOfflineLlm({
    promptScript: () => (async function* () {
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'tool-call-delta', index: 0, id: 't1', name: 'cua', argumentsDelta: '{}' }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
    })(),
  })
  host.register('fast-local')
  const manager = createModelRouteManager({ llm: host.llm }, { policyResolver: policyAllowing([{ provider: 'fast-local', model: 'flash-lite' }]) })
  const s1 = manager.startTask({ taskId: 'task-1', mainRoute, grant: validGrant() })
  const s2 = manager.startTask({ taskId: 'task-2', mainRoute, grant: validGrant() })
  const r1 = await s1.judge({ subgoal: 't1', candidates: [{ role: 'button', label: 'A' }] })
  assert.equal(r1.outcome, 'invalid-output')
  assert.equal(r1.code, 'TOOL_USE_FORBIDDEN')

  // s1 改回正常模型响应以拿到编号，再让 s2 模型尝试猜 s1 的编号
  let foreignId
  const host2 = makeOfflineLlm({
    promptScript: (options) => {
      const p = JSON.parse(options.messages.at(-1).content[0].text)
      const id = foreignId ?? p.candidates[0].candidateId
      return textChunks(JSON.stringify({ action: 'choose', candidateId: id }))
    },
  })
  host2.register('fast-local')
  const m2 = createModelRouteManager({ llm: host2.llm }, { policyResolver: policyAllowing([{ provider: 'fast-local', model: 'flash-lite' }]) })
  const a = m2.startTask({ taskId: 'task-a', mainRoute, grant: validGrant() })
  const b = m2.startTask({ taskId: 'task-b', mainRoute, grant: validGrant() })
  const ra = await a.judge({ subgoal: '甲', candidates: [{ role: 'button', label: '甲按钮' }] })
  assert.ok(ra.proposal?.candidateId)
  foreignId = ra.proposal.candidateId
  const rb = await b.judge({ subgoal: '乙', candidates: [{ role: 'button', label: '乙按钮' }] })
  assert.equal(rb.outcome, 'invalid-output')
  assert.equal(rb.code, 'CANDIDATE_OUT_OF_RANGE')
  manager.close(); m2.close()
})

test('脱敏与最小字段：只发送必要字段并脱敏路径/邮箱/令牌，敏感标记不进请求或审计', async () => {
  let receivedText = ''
  const host = makeOfflineLlm({
    promptScript: (options) => {
      receivedText += options.system + '\n' + options.messages.map((m) => m.content.map((b) => b.text ?? '').join('')).join('\n')
      const p = JSON.parse(options.messages.at(-1).content[0].text)
      return textChunks(JSON.stringify({ action: 'choose', candidateId: p.candidates[0].candidateId }))
    },
  })
  host.register('fast-local')
  const manager = createModelRouteManager({ llm: host.llm }, { policyResolver: policyAllowing([{ provider: 'fast-local', model: 'flash-lite' }]) })
  const session = manager.startTask({ taskId: 'task-redact', mainRoute, grant: validGrant() })
  const res = await session.judge({
    subgoal: '把 C:\\Users\\ExampleUser\\secret-dir\\plan.docx 发到 boss@example.com',
    candidates: [{ role: 'button', label: '用 sk-live-ABCDEF1234567890 授权下载', state: 'enabled', internalDebug: undefined }],
  }).catch(() => null)
  // 多余未声明字段 internalDebug 也应被拒；再用纯白名单字段验证脱敏
  assert.equal(res.outcome, 'refused')
  assert.equal(res.code, 'FORBIDDEN_INPUT_FIELD')

  const ok = await session.judge({
    subgoal: '把 C:\\Users\\ExampleUser\\secret-dir\\plan.docx 发给 boss@example.com',
    candidates: [{ role: 'button', label: '令牌 sk-live-ABCDEF1234567890 下载 https://intra.example/doc?token=topsecret', state: 'enabled' }],
  })
  assert.equal(ok.outcome, 'proposal')
  assert.equal(host.promptDispatches.length, 1)
  for (const leak of ['ExampleUser', 'plan.docx', 'boss@example.com', 'sk-live-ABCDEF1234567890', 'topsecret', 'C:\\Users']) {
    assert.equal(receivedText.includes(leak), false, '请求不得包含 ' + leak)
  }
  assert.deepEqual(Object.keys(JSON.parse(host.promptDispatches[0].messages[0].content[0].text).candidates[0]).sort(), ['candidateId', 'label', 'role', 'state'])
  const auditJson = JSON.stringify(session.audit())
  for (const leak of ['ExampleUser', 'plan.docx', 'boss@example.com', 'sk-live-ABCDEF1234567890', 'topsecret', '授权下载', 'subgoal', 'label']) {
    assert.equal(auditJson.includes(leak), false, '审计不得包含 ' + leak)
  }
  const entries = session.audit()
  assert.equal(entries.length, 2)
  assert.equal(entries[1].outcome, 'proposal')
  assert.equal(entries[1].permissionSource, 'user-explicit-task-optin')
  assert.deepEqual(entries[1].resolvedRoute, { provider: 'fast-local', model: 'flash-lite', reasoningEffort: 'low' })
  assert.equal(entries[1].cost, null)
  assert.equal(typeof entries[1].durationMs, 'number')
  manager.close()
})

test('不可脱敏内容与超长/超量输入一律拒绝且不发送数据，上下文轮数受硬上限约束', async () => {
  const base = () => {
    const host = makeOfflineLlm()
    host.register('fast-local')
    const manager = createModelRouteManager({ llm: host.llm }, { policyResolver: policyAllowing([{ provider: 'fast-local', model: 'flash-lite' }]) })
    return { host, manager }
  }
  const badInputs = [
    { input: { subgoal: 'x', candidates: [{ role: 'button', label: 'a', path: 'C:\\a.txt' }] }, grant: validGrant(), code: 'FORBIDDEN_INPUT_FIELD' },
    { input: { subgoal: 'x', candidates: [{ role: 'button', label: 'a', fullTree: [] }] }, grant: validGrant(), code: 'FORBIDDEN_INPUT_FIELD' },
    { input: { subgoal: 'x', candidates: [{ role: 'button', label: 123 }] }, grant: validGrant(), code: 'INVALID_INPUT' },
    { input: { subgoal: '', candidates: [{ role: 'button', label: 'a' }] }, grant: validGrant(), code: 'INVALID_INPUT' },
    { input: { subgoal: 'x', candidates: [] }, grant: validGrant(), code: 'INVALID_INPUT' },
    { input: { subgoal: 'x', candidates: [{ role: 'button', label: '-----BEGIN PRIVATE KEY-----\\nABC\\n-----END PRIVATE KEY-----' }] }, grant: validGrant(), code: 'UNREDACTABLE_CONTENT' },
    { input: { subgoal: 'x', candidates: Array.from({ length: 40 }, (_, i) => ({ role: 'button', label: 'b' + i })) }, grant: validGrant(), code: 'TOO_MANY_CANDIDATES' },
    { input: { subgoal: 'x', candidates: [{ role: 'button', label: '长'.repeat(3000) }] }, grant: validGrant({ maxInputBytes: 1024 }), code: 'INPUT_TOO_LARGE' },
    { input: { subgoal: 'x', candidates: [{ role: 'button', label: 'a' }] }, grant: validGrant({ maxInputBytes: 999999 }), code: 'INVALID_GRANT' },
    { input: { subgoal: 'x', candidates: [{ role: 'button', label: 'a' }] }, grant: validGrant({ permissionSource: '' }), code: 'INVALID_GRANT' },
  ]
  for (const item of badInputs) {
    const { host, manager } = base()
    const s = manager.startTask({ taskId: 't-bad', mainRoute, grant: item.grant })
    const r = await s.judge(item.input)
    assert.equal(r.outcome, 'refused', item.code)
    assert.equal(r.code, item.code, item.code)
    assert.equal(host.promptDispatches.length, 0, item.code + ' 零派发')
    assert.ok(s.audit().some((e) => e.outcome === 'refused' && e.code === item.code), '拒绝也须进脱敏审计')
    manager.close()
  }

  const { host, manager } = base()
  const s = manager.startTask({ taskId: 't-hist', mainRoute, grant: validGrant({ maxHistoryTurns: 2 }) })
  for (let i = 0; i < 4; i++) {
    const r = await s.judge({ subgoal: '第' + i + '步', candidates: [{ role: 'button', label: '按钮' + i }] })
    assert.equal(r.outcome, 'proposal')
  }
  const lastPayload = JSON.parse(host.promptDispatches[3].messages[0].content[0].text)
  assert.equal(lastPayload.priorDecisions.length, 2, '上下文轮数不超过 maxHistoryTurns')
  manager.close()
})

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function waitFor(cond, ms = 500) {
  const start = Date.now()
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error('waitFor 超时')
    await sleep(5)
  }
}

test('取消矩阵：第一次调用前取消、在途合作取消、两次判断间撤销授权均零后续派发', async () => {
  const policy = policyAllowing([{ provider: 'fast-local', model: 'flash-lite' }])
  {
    const host = makeOfflineLlm(); host.register('fast-local')
    const m = createModelRouteManager({ llm: host.llm }, { policyResolver: policy })
    const s = m.startTask({ taskId: 't-pre-cancel', mainRoute, grant: validGrant() })
    const ac = new AbortController(); ac.abort()
    const r = await s.judge({ subgoal: 'x', candidates: [{ role: 'button', label: 'a' }] }, { signal: ac.signal })
    assert.equal(r.outcome, 'cancelled')
    assert.equal(host.promptDispatches.length, 0)
    s.cancel()
    const r2 = await s.judge({ subgoal: 'x', candidates: [{ role: 'button', label: 'a' }] })
    assert.equal(r2.outcome, 'cancelled')
    assert.equal(r2.code, 'TASK_CANCELLED')
    assert.equal(host.promptDispatches.length, 0)
    m.close()
  }
  {
    let sawSignal = false
    let sawAborted = false
    const host = makeOfflineLlm({
      promptScript: (options) => (async function* () {
        sawSignal = options.signal instanceof AbortSignal
        yield { type: 'text-delta', index: 0, text: '{"action":"choose","candidateId":"' + JSON.parse(options.messages[0].content[0].text).candidates[0].candidateId + '"}' }
        await new Promise((resolve) => {
          if (options.signal.aborted) return resolve()
          options.signal.addEventListener('abort', resolve, { once: true })
        })
        sawAborted = options.signal.aborted
        yield { type: 'finish', reason: { kind: 'aborted', failure: { code: 'ABORTED', message: 'aborted' } } }
      })(),
    })
    host.register('fast-local')
    const m = createModelRouteManager({ llm: host.llm }, { policyResolver: policy })
    const s = m.startTask({ taskId: 't-inflight-cancel', mainRoute, grant: validGrant() })
    const pending = s.judge({ subgoal: 'x', candidates: [{ role: 'button', label: 'a' }] })
    await waitFor(() => host.promptDispatches.length === 1)
    s.cancel()
    const r = await pending
    assert.equal(sawSignal, true)
    assert.equal(sawAborted, true)
    assert.equal(r.outcome, 'cancelled')
    assert.equal(r.proposal, undefined)
    assert.equal(s.status().inFlight, 0)
    assert.equal(s.audit().at(-1).inFlightAfter, 0)
    m.close()
  }
  {
    const host = makeOfflineLlm(); host.register('fast-local')
    const m = createModelRouteManager({ llm: host.llm }, { policyResolver: policy })
    const s = m.startTask({ taskId: 't-between', mainRoute, grant: validGrant() })
    const r1 = await s.judge({ subgoal: '第一次', candidates: [{ role: 'button', label: 'a' }] })
    assert.equal(r1.outcome, 'proposal')
    s.revoke('user withdrew grant')
    const r2 = await s.judge({ subgoal: '第二次', candidates: [{ role: 'button', label: 'b' }] })
    assert.equal(r2.outcome, 'refused')
    assert.equal(r2.code, 'GRANT_REVOKED')
    assert.equal(host.promptDispatches.length, 1)
    m.close()
  }
})

test('撤销在途请求时隔离忽略 abort 的迟到合法回复，不触发下一步并清理迭代器', async () => {
  let generatorClosed = false
  const host = makeOfflineLlm({
    promptScript: (options) => (async function* () {
      try {
        await sleep(80)
        const cid = JSON.parse(options.messages[0].content[0].text).candidates[0].candidateId
        yield { type: 'text-delta', index: 0, text: JSON.stringify({ action: 'choose', candidateId: cid }) }
        yield { type: 'finish', reason: { kind: 'stop' } }
      } finally {
        generatorClosed = true
      }
    })(),
  })
  host.register('fast-local')
  const manager = createModelRouteManager({ llm: host.llm }, { policyResolver: policyAllowing([{ provider: 'fast-local', model: 'flash-lite' }]) })
  const session = manager.startTask({ taskId: 't-late', mainRoute, grant: validGrant() })
  const start = Date.now()
  const pending = session.judge({ subgoal: '慢判断', candidates: [{ role: 'button', label: '敏感按钮' }] })
  await waitFor(() => host.promptDispatches.length === 1)
  session.revoke()
  const r = await pending
  const elapsed = Date.now() - start
  assert.ok(elapsed < 70, '撤销后应立即返回而不等迟到模型回复，实际 ' + elapsed + 'ms')
  assert.equal(r.outcome, 'cancelled')
  assert.equal(r.code, 'GRANT_REVOKED')
  assert.equal(r.proposal, undefined)
  const auditLast = session.audit().at(-1)
  assert.equal(auditLast.lateResultDiscarded, true)
  assert.equal(JSON.stringify(session.audit()).includes('敏感按钮'), false)
  await sleep(130)
  assert.equal(generatorClosed, true, '迟到的生成器最终应被 return 清理')
  assert.equal(session.status().inFlight, 0)
  manager.close()
})

test('宿主策略在两次判断间变化或过期、并发重复判断、超时时均正确拒绝并清理', async () => {
  let routes = [{ provider: 'fast-local', model: 'flash-lite' }]
  const host1 = makeOfflineLlm(); host1.register('fast-local')
  const m1 = createModelRouteManager({ llm: host1.llm }, { policyResolver: () => ({ status: 'authorized', routes, source: 'host:subagentModelSelection' }) })
  const s1 = m1.startTask({ taskId: 't-pol-revoke', mainRoute, grant: validGrant() })
  assert.equal((await s1.judge({ subgoal: '1', candidates: [{ role: 'button', label: 'a' }] })).outcome, 'proposal')
  routes = []
  const rPol = await s1.judge({ subgoal: '2', candidates: [{ role: 'button', label: 'b' }] })
  assert.equal(rPol.outcome, 'refused')
  assert.equal(rPol.code, 'ROUTE_NOT_ALLOWED_BY_POLICY')
  assert.equal(host1.promptDispatches.length, 1)
  m1.close()

  const host2 = makeOfflineLlm(); host2.register('fast-local')
  const m2b = createModelRouteManager({ llm: host2.llm }, { policyResolver: policyAllowing([{ provider: 'fast-local', model: 'flash-lite' }]) })
  const s2 = m2b.startTask({ taskId: 't-exp', mainRoute, grant: validGrant({ expiresAtMs: Date.now() - 10 }) })
  const rExp = await s2.judge({ subgoal: 'x', candidates: [{ role: 'button', label: 'a' }] })
  assert.equal(rExp.outcome, 'refused')
  assert.equal(rExp.code, 'GRANT_EXPIRED')
  assert.equal(host2.promptDispatches.length, 0)
  m2b.close()

  const host3 = makeOfflineLlm({
    promptScript: () => (async function* () {
      await new Promise(() => {})
      yield { type: 'finish', reason: { kind: 'stop' } }
    })(),
  })
  host3.register('fast-local')
  const m3 = createModelRouteManager({ llm: host3.llm }, { policyResolver: policyAllowing([{ provider: 'fast-local', model: 'flash-lite' }]) })
  const s3 = m3.startTask({ taskId: 't-timeout', mainRoute, grant: validGrant({ timeoutMs: 50 }) })
  const p1 = s3.judge({ subgoal: 'x', candidates: [{ role: 'button', label: 'a' }] })
  await waitFor(() => host3.promptDispatches.length === 1)
  const dup = await s3.judge({ subgoal: '并发', candidates: [{ role: 'button', label: 'b' }] })
  assert.equal(dup.outcome, 'refused')
  assert.equal(dup.code, 'JUDGMENT_IN_FLIGHT')
  const rTimeout = await p1
  assert.equal(rTimeout.outcome, 'timeout')
  assert.equal(rTimeout.code, 'MODEL_ROUTE_TIMEOUT')
  assert.equal(s3.status().inFlight, 0)
  const tAudit = s3.audit().find((e) => e.code === 'MODEL_ROUTE_TIMEOUT')
  assert.ok(tAudit)
  assert.equal(tAudit.timeoutMs, 50)
  assert.notEqual(tAudit.cleanup, 'not-started')
  assert.equal(tAudit.inFlightAfter, 0)
  assert.equal(host3.promptDispatches.length, 1)
  m3.close()
})

test('返回摘要含许可来源与数据去向，usage 有值而费用未知，管理器关闭后新任务不可用', async () => {
  const host = makeOfflineLlm({
    promptScript: (options) => {
      const p = JSON.parse(options.messages[0].content[0].text)
      return (async function* () {
        yield { type: 'text-delta', index: 0, text: JSON.stringify({ action: 'choose', candidateId: p.candidates[0].candidateId }) }
        yield { type: 'usage', usage: { inputTokens: 31, outputTokens: 7 } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  })
  host.register('fast-local')
  const manager = createModelRouteManager({ llm: host.llm }, { policyResolver: policyAllowing([{ provider: 'fast-local', model: 'flash-lite' }]) })
  const s = manager.startTask({ taskId: 't-summary', mainRoute, grant: validGrant() })
  const r = await s.judge({ subgoal: '选', candidates: [{ role: 'button', label: 'a' }] })
  assert.equal(r.permissionSource, 'user-explicit-task-optin')
  assert.equal(r.dataDestination, 'fast-local')
  assert.deepEqual(r.usage, { inputTokens: 31, outputTokens: 7 })
  assert.equal(r.cost, null)
  manager.close()
  const afterClose = manager.startTask({ taskId: 't-after-close', mainRoute, grant: validGrant() })
  const r2 = await afterClose.judge({ subgoal: '选', candidates: [{ role: 'button', label: 'a' }] })
  assert.equal(r2.outcome, 'refused')
  assert.equal(r2.code, 'SESSION_CLOSED')
  assert.equal(host.promptDispatches.length, 1)
})
