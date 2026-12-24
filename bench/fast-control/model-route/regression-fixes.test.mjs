import test from 'node:test'
import assert from 'node:assert/strict'
import { createModelRouteManager } from '../../../fast-control/model-route/index.mjs'

// 仍只在已批准公开接缝测试：manager.startTask -> session.judge/audit/status/revoke/close 与模型适配器边界。

const mainRoute = { provider: 'main-provider', model: 'main-model' }
const policyOk = () => ({ status: 'authorized', routes: [{ provider: 'fast-local', model: 'flash-lite' }], source: 'test-policy' })

function grantOf(overrides = {}) {
  return {
    enabled: true, permissionId: 'p-fix', permissionSource: 'user-explicit-task-optin',
    route: { provider: 'fast-local', model: 'flash-lite' },
    reasoningEffort: 'low', reasoningEfforts: ['low'], dataDestination: 'fast-local',
    maxInputBytes: 2048, maxOutputTokens: 120, timeoutMs: 300, maxHistoryTurns: 2,
    ...overrides,
  }
}

function textStream(obj, reason = { kind: 'stop' }) {
  return (async function* () {
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: typeof obj === 'string' ? obj : JSON.stringify(obj) }
    if (reason) yield { type: 'finish', reason }
  })()
}

function makeControlledLlm(overrides = {}) {
  const promptDispatches = []
  const prepareCalls = []
  const llm = {
    listProviders: () => [{ id: 'fast-local' }],
    async prepareCall(config, signal) {
      prepareCalls.push(config)
      if (overrides.beforeReturn) await overrides.beforeReturn(config, signal)
      if (overrides.throwOnPrepare) throw overrides.throwOnPrepare
      signal?.throwIfAborted()
      const resolved = overrides.resolvedConfig ? overrides.resolvedConfig(config) : { ...config }
      let dispatched = false
      return {
        config: resolved,
        stream: (options) => {
          if (dispatched) throw new Error('INVALID_PREPARED_CALL')
          dispatched = true
          promptDispatches.push(options)
          if (overrides.stream) return overrides.stream(options, promptDispatches.length)
          const p = JSON.parse(options.messages[0].content[0].text)
          return textStream({ action: 'choose', candidateId: p.candidates[0].candidateId })
        },
      }
    },
  }
  return { llm, promptDispatches, prepareCalls }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function waitFor(cond, ms = 500) {
  const t0 = Date.now()
  while (!cond()) { if (Date.now() - t0 > ms) throw new Error('waitFor 超时'); await sleep(5) }
}

test('resolvePolicy 挂起必须受任务超时约束，且零模型派发', async () => {
  const h = makeControlledLlm()
  const m = createModelRouteManager({ llm: h.llm }, { policyResolver: () => new Promise(() => {}) })
  const s = m.startTask({ taskId: 't-pol-timeout', mainRoute, grant: grantOf({ timeoutMs: 40 }) })
  const t0 = Date.now()
  const r = await s.judge({ subgoal: 'x', candidates: [{ role: 'button', label: 'a' }] })
  assert.equal(r.outcome, 'timeout')
  assert.equal(r.code, 'MODEL_ROUTE_TIMEOUT')
  assert.ok(Date.now() - t0 < 250)
  assert.equal(h.promptDispatches.length, 0)
  assert.equal(h.prepareCalls.length, 0)
  assert.equal(s.status().inFlight, 0)
  assert.equal(s.audit().at(-1).inFlightAfter, 0)
  m.close()
})

test('任务许可在 startTask 时深冻结：外部突变原 grant 对象/嵌套路由/档位/额度不改变任务', async () => {
  const g = grantOf()
  const h = makeControlledLlm()
  const m = createModelRouteManager({ llm: h.llm }, { policyResolver: policyOk })
  const s = m.startTask({ taskId: 't-freeze', mainRoute, grant: g })
  // 外部恶意/并发篡改原对象及嵌套引用
  g.route.model = 'evil-model'
  g.route.provider = 'evil-provider'
  g.dataDestination = 'evil-provider'
  g.reasoningEffort = 'high'
  g.reasoningEfforts.push('high')
  g.maxOutputTokens = 999
  g.maxInputBytes = 16384
  g.enabled = false
  const r = await s.judge({ subgoal: 'x', candidates: [{ role: 'button', label: 'a' }] })
  assert.equal(r.outcome, 'proposal')
  assert.deepEqual(r.route, { provider: 'fast-local', model: 'flash-lite', reasoningEffort: 'low' })
  assert.equal(h.promptDispatches[0].maxTokens, 120)
  assert.equal(h.promptDispatches[0].model, 'flash-lite')
  assert.equal(s.audit().at(-1).requestedRoute.model, 'flash-lite')
  m.close()
})

test('宿主策略返回时任务许可已过期：不再准备、派发或交付建议', async t => {
  let now = 0
  t.mock.method(Date, 'now', () => now)
  for (const expireDuring of [1, 2, 3]) {
    const h = makeControlledLlm()
    let checks = 0
    const m = createModelRouteManager(h, {
      policyResolver: async () => {
        if (++checks === expireDuring) now += 100
        return policyOk()
      },
    })
    const s = m.startTask({ taskId: 'exp', mainRoute, grant: grantOf({ expiresAtMs: now + 100 }) })
    const r = await s.judge({ subgoal: 'x', candidates: [{ role: 'button', label: 'a' }] })
    assert.equal(r.code, 'GRANT_EXPIRED')
    assert.equal(h.prepareCalls.length, expireDuring === 1 ? 0 : 1)
    assert.equal(h.promptDispatches.length, expireDuring === 3 ? 1 : 0)
    if (expireDuring === 3) assert.equal(s.audit().at(-1).lateResultDiscarded, true)
    m.close()
  }
})

test('prepare 异步完成后重查策略、任务状态与过期：期间撤权或过期则零 prompt 派发', async () => {
  // 1) prepare 期间宿主策略撤权
  let allow = true
  const h1 = makeControlledLlm({ beforeReturn: async () => { await sleep(30); allow = false } })
  const m1 = createModelRouteManager({ llm: h1.llm }, {
    policyResolver: () => allow ? policyOk() : ({ status: 'authorized', routes: [], source: 'test-policy' }),
  })
  const s1 = m1.startTask({ taskId: 't-after-prepare-pol', mainRoute, grant: grantOf() })
  const r1 = await s1.judge({ subgoal: 'x', candidates: [{ role: 'button', label: 'a' }] })
  assert.equal(r1.outcome, 'refused')
  assert.equal(r1.code, 'ROUTE_NOT_ALLOWED_BY_POLICY')
  assert.equal(h1.promptDispatches.length, 0, 'prepare 期间撤权后不得调用 stream')
  m1.close()

  // 2) prepare 期间许可到期
  const h2 = makeControlledLlm({ beforeReturn: () => sleep(50) })
  const m2 = createModelRouteManager({ llm: h2.llm }, { policyResolver: policyOk })
  const s2 = m2.startTask({ taskId: 't-after-prepare-exp', mainRoute, grant: grantOf({ expiresAtMs: Date.now() + 20 }) })
  const r2 = await s2.judge({ subgoal: 'x', candidates: [{ role: 'button', label: 'a' }] })
  assert.equal(r2.outcome, 'refused')
  assert.equal(r2.code, 'GRANT_EXPIRED')
  assert.equal(h2.promptDispatches.length, 0)
  m2.close()
})

test('prepare 后核对实际命中档位与额度，拒绝缺失/不符档位、超额输出与超调用额度', async () => {
  // 缺失任务档位（即使 reasoningEfforts 塞 undefined）
  {
    const h = makeControlledLlm()
    const m = createModelRouteManager({ llm: h.llm }, { policyResolver: policyOk })
    const s = m.startTask({ taskId: 'miss-eff', mainRoute, grant: grantOf({ reasoningEffort: undefined, reasoningEfforts: [undefined] }) })
    const r = await s.judge({ subgoal: 'x', candidates: [{ role: 'button', label: 'a' }] })
    assert.equal(r.outcome, 'refused'); assert.equal(r.code, 'EFFORT_NOT_ALLOWED')
    assert.equal(h.promptDispatches.length, 0); m.close()
  }
  // prepare 返回的生效档位被改成未许可的高档或 undefined
  for (const badEffort of ['high', undefined]) {
    const h = makeControlledLlm({ resolvedConfig: (c) => ({ ...c, reasoningEffort: badEffort }) })
    const m = createModelRouteManager({ llm: h.llm }, { policyResolver: policyOk })
    const s = m.startTask({ taskId: 'bad-res-eff', mainRoute, grant: grantOf({ reasoningEffort: 'low', reasoningEfforts: ['low'] }) })
    const r = await s.judge({ subgoal: 'x', candidates: [{ role: 'button', label: 'a' }] })
    assert.equal(r.outcome, 'refused'); assert.equal(r.code, 'EFFORT_NOT_ALLOWED', String(badEffort))
    assert.equal(h.promptDispatches.length, 0); m.close()
  }
  // prepare 默认物化出超过任务许可的 maxTokens
  {
    const h = makeControlledLlm({ resolvedConfig: (c) => ({ ...c, maxTokens: 500 }) })
    const m = createModelRouteManager({ llm: h.llm }, { policyResolver: policyOk })
    const s = m.startTask({ taskId: 'quota-tok', mainRoute, grant: grantOf({ maxOutputTokens: 120 }) })
    const r = await s.judge({ subgoal: 'x', candidates: [{ role: 'button', label: 'a' }] })
    assert.equal(r.outcome, 'refused'); assert.equal(r.code, 'OUTPUT_QUOTA_EXCEEDED')
    assert.equal(h.promptDispatches.length, 0); m.close()
  }
  // 任务模型调用次数额度 maxCalls
  {
    const h = makeControlledLlm()
    const m = createModelRouteManager({ llm: h.llm }, { policyResolver: policyOk })
    const s = m.startTask({ taskId: 'quota-calls', mainRoute, grant: grantOf({ maxCalls: 1 }) })
    assert.equal((await s.judge({ subgoal: '1', candidates: [{ role: 'button', label: 'a' }] })).outcome, 'proposal')
    const r2 = await s.judge({ subgoal: '2', candidates: [{ role: 'button', label: 'b' }] })
    assert.equal(r2.outcome, 'refused'); assert.equal(r2.code, 'CALL_QUOTA_EXCEEDED')
    assert.equal(h.promptDispatches.length, 1); m.close()
  }
})

test('在途流期间宿主策略撤权：即使模型正常产完合法 JSON 也拒收为迟到/已撤权结果且不写历史', async () => {
  let policyOn = true
  let pushSecond
  const secondReady = new Promise((r) => { pushSecond = r })
  let callNo = 0
  const h = makeControlledLlm({
    stream: (options) => {
      callNo += 1
      const thisCall = callNo
      return (async function* () {
        const p = JSON.parse(options.messages[0].content[0].text)
        yield { type: 'text-delta', index: 0, text: thisCall === 1 ? '{"action":"cho' : '{"action":"stop"}' }
        if (thisCall === 1) {
          await secondReady
          yield { type: 'text-delta', index: 0, text: 'ose","candidateId":"' + p.candidates[0].candidateId + '"}' }
        }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  })
  const m = createModelRouteManager({ llm: h.llm }, {
    policyResolver: () => policyOn ? policyOk() : ({ status: 'authorized', routes: [], source: 'test-policy' }),
  })
  const s = m.startTask({ taskId: 't-midflight-revoke', mainRoute, grant: grantOf() })
  const pending = s.judge({ subgoal: '在途判断', candidates: [{ role: 'button', label: '目标按钮' }] })
  await waitFor(() => h.promptDispatches.length === 1)
  policyOn = false
  pushSecond()
  const r = await pending
  assert.equal(r.outcome, 'refused')
  assert.equal(r.code, 'ROUTE_NOT_ALLOWED_BY_POLICY')
  assert.equal(r.proposal, undefined)
  assert.equal(s.audit().at(-1).lateResultDiscarded, true)
  // 恢复策略后再判断，历史里不得包含刚才被拒收的候选选择
  policyOn = true
  const rNext = await s.judge({ subgoal: '撤权恢复后新判断', candidates: [{ role: 'button', label: '另一按钮' }] })
  assert.equal(rNext.outcome, 'proposal')
  assert.equal(rNext.proposal.kind, 'stop')
  const secondWire = JSON.parse(h.promptDispatches[1].messages[0].content[0].text)
  assert.equal(secondWire.priorDecisions.length, 0, '被拒收的迟到选择不得写入有界历史')
  m.close()
})

test('不明 finish.kind 不得当作正常结束解析为 proposal', async () => {
  for (const kind of ['paused', 'unknown', '', null]) {
    const h = makeControlledLlm({
      stream: (options) => {
        const p = JSON.parse(options.messages[0].content[0].text)
        return textStream({ action: 'choose', candidateId: p.candidates[0].candidateId }, kind === null ? {} : { kind })
      },
    })
    const m = createModelRouteManager({ llm: h.llm }, { policyResolver: policyOk })
    const s = m.startTask({ taskId: 't-bad-finish', mainRoute, grant: grantOf() })
    const r = await s.judge({ subgoal: 'x', candidates: [{ role: 'button', label: 'a' }] })
    assert.equal(r.outcome, 'invalid-output', String(kind))
    assert.equal(r.code, 'INVALID_FINISH_REASON', String(kind))
    m.close()
  }
})

test('role 字段同样拦截不可脱敏内容与敏感模式，超长原始字段在脱敏前即拒绝', async () => {
  // role 含自定义不可脱敏标记 / 私钥
  for (const badRole of ['-----BEGIN PRIVATE KEY-----', '含 SYNTHETIC_ROLE_SECRET 的角色']) {
    const h = makeControlledLlm()
    const m = createModelRouteManager({ llm: h.llm }, { policyResolver: policyOk, unredactablePatterns: [/SYNTHETIC_ROLE_SECRET/] })
    const s = m.startTask({ taskId: 'role-secret', mainRoute, grant: grantOf() })
    const r = await s.judge({ subgoal: 'x', candidates: [{ role: badRole, label: '正常标签' }] })
    assert.equal(r.outcome, 'refused'); assert.equal(r.code, 'UNREDACTABLE_CONTENT', badRole)
    assert.equal(h.promptDispatches.length, 0); m.close()
  }
  // role 里的邮箱/令牌也脱敏
  {
    const h = makeControlledLlm()
    const m = createModelRouteManager({ llm: h.llm }, { policyResolver: policyOk })
    const s = m.startTask({ taskId: 'role-redact', mainRoute, grant: grantOf() })
    const r = await s.judge({ subgoal: 'x', candidates: [{ role: '管理员 boss@example.com', label: '确定' }] })
    assert.equal(r.outcome, 'proposal')
    assert.ok(!JSON.stringify(h.promptDispatches[0].messages).includes('boss@example.com'))
    m.close()
  }
  // 原始超长但脱敏后会变极短的字段（路径）与超长 subgoal/role 必须脱敏前拒绝
  const oversized = [
    { role: 'button', label: 'C:\\Users\\' + 'a'.repeat(20000) + '\\secret.txt' },
    { role: 'r'.repeat(200), label: 'a' },
  ]
  for (const c of oversized) {
    const h = makeControlledLlm()
    const m = createModelRouteManager({ llm: h.llm }, { policyResolver: policyOk })
    const s = m.startTask({ taskId: 'raw-len', mainRoute, grant: grantOf() })
    const r = await s.judge({ subgoal: 'x', candidates: [c] })
    assert.equal(r.outcome, 'refused'); assert.equal(r.code, 'INPUT_TOO_LARGE')
    assert.equal(h.promptDispatches.length, 0); m.close()
  }
  {
    const h = makeControlledLlm()
    const m = createModelRouteManager({ llm: h.llm }, { policyResolver: policyOk })
    const s = m.startTask({ taskId: 'raw-subgoal', mainRoute, grant: grantOf() })
    const r = await s.judge({ subgoal: 's'.repeat(10000), candidates: [{ role: 'button', label: 'a' }] })
    assert.equal(r.outcome, 'refused'); assert.equal(r.code, 'INPUT_TOO_LARGE')
    assert.equal(h.promptDispatches.length, 0); m.close()
  }
})

test('含空格私有路径（Windows/UNC/POSIX）与明文 password/Bearer/密码形式不得泄漏到请求或审计', async () => {
  const secrets = ['Alice Wong', 'My Private Docs', '薪资明细', 'final.docx', 'fileserver', '部门共享', '工资表', 'alice wong', 'Private Folder', 'MyPassw0rd', 'AnotherSecret77', '我的秘密口令', 'eyJhbGciOiJIUzI1NiJ9']
  const subgoal = '处理 C:\\Users\\Alice Wong\\My Private Docs\\薪资明细 final.docx 和 \\\\fileserver\\部门共享 机密\\工资表.xlsx 与 /Users/alice wong/Private Folder/doc.pdf'
  const label = 'password=MyPassw0rd!99 password: "AnotherSecret77" 密码：我的秘密口令 Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.abc.def'
  const h = makeControlledLlm()
  const m = createModelRouteManager({ llm: h.llm }, { policyResolver: policyOk })
  const s = m.startTask({ taskId: 'space-secret', mainRoute, grant: grantOf() })
  const r = await s.judge({ subgoal, candidates: [{ role: 'button', label }] })
  assert.equal(r.outcome, 'proposal')
  const wire = JSON.stringify(h.promptDispatches[0])
  const audit = JSON.stringify(s.audit())
  for (const sec of secrets) {
    assert.equal(wire.includes(sec), false, '请求泄漏：' + sec)
    assert.equal(audit.includes(sec), false, '审计泄漏：' + sec)
  }
  m.close()
})
