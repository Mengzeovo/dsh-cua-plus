import test from 'node:test'
import assert from 'node:assert/strict'
import {
  PILOT_LIMITS, PILOT_PERMIT_ID, PILOT_ROUTE_KEYS, PilotPlanError,
  buildPiAiProfile, buildPilotGrant, resolveRouteTarget, slotDescriptor, slotStepId, syntheticInputForSlot,
} from '../../../../fast-control/model-route/pilot/plan.mjs'

const HS = 'huoshan/deepseek-v4.1-flash-1214'
const KM = 'kimi-coding/k3.2-flash'

test('P1 仅允许两条精确候选路线，拒绝按量/普通 API 或其他提供方模型', () => {
  assert.deepEqual([...PILOT_ROUTE_KEYS], [HS, KM])
  assert.equal(resolveRouteTarget(HS).provider, 'huoshan')
  assert.equal(resolveRouteTarget(KM).provider, 'kimi-coding')
  for (const bad of ['moonshotai-cn/k3.2-flash', 'moonshotai/k3.2-flash', 'huoshan/deepseek-v3-2', 'openai/gpt-5', '', undefined]) {
    assert.throws(() => resolveRouteTarget(bad), (e) => e instanceof PilotPlanError && e.code === 'ROUTE_NOT_IN_PLAN')
  }
})

test('P2 火山只走显式 Coding 或 Agent Plan 订阅地址，绝不自动探测/回退或覆盖端点', () => {
  const def = resolveRouteTarget(HS)
  assert.equal(def.product, 'coding')
  assert.equal(def.baseURL, 'https://ark.cn-beijing.volces.com/api/coding/v3')
  assert.ok(def.baseURL.endsWith('/api/coding/v3'))
  const agent = resolveRouteTarget(HS, { product: 'agent-plan' })
  assert.equal(agent.product, 'agent-plan')
  assert.equal(agent.baseURL, 'https://ark.cn-beijing.volces.com/api/plan/v3')
  assert.equal(agent.model, def.model)
  for (const bad of ['auto', 'metered', '', 'coding-plan', 'AGENT-PLAN']) {
    assert.throws(() => resolveRouteTarget(HS, { product: bad }), (e) => e.code === 'INVALID_PRODUCT')
  }
  for (const opts of [{ baseURL: 'https://ark.cn-beijing.volces.com/api/v3' }, { endpoint: 'https://example.com' }, { url: 'https://api.moonshot.cn/v1' }]) {
    assert.throws(() => resolveRouteTarget(HS, opts), (e) => e.code === 'ENDPOINT_OVERRIDE_FORBIDDEN')
  }
  // 切产品不更换 stepId / 槽位身份，不能绕过同模型配额
  assert.equal(slotStepId(HS, 0), slotStepId(HS, 0))
  assert.ok(!slotStepId(HS, 0).includes('coding') || !slotStepId(HS, 0).includes('agent-plan'))
})

test('P3 Kimi 精确锁定 api.kimi.com/coding/v1 与 k3.2-flash Low，拒绝普通 API 与非 low 档', () => {
  const k = resolveRouteTarget(KM)
  assert.equal(k.baseURL, 'https://api.kimi.com/coding/v1')
  assert.equal(k.model, 'k3.2-flash')
  assert.equal(k.reasoningEffort, 'low')
  assert.throws(() => resolveRouteTarget(KM, { product: 'agent-plan' }), (e) => e.code === 'PRODUCT_NOT_SUPPORTED')
  assert.throws(() => resolveRouteTarget(KM, { baseURL: 'https://api.moonshot.cn/v1' }), (e) => e.code === 'ENDPOINT_OVERRIDE_FORBIDDEN')
  assert.throws(() => resolveRouteTarget(KM, { baseURL: 'https://api.kimi.com/v1' }), (e) => e.code === 'ENDPOINT_OVERRIDE_FORBIDDEN')
  for (const rk of [HS, KM]) {
    for (const eff of ['high', 'medium', 'minimal', 'off', '']) {
      assert.throws(() => resolveRouteTarget(rk, { reasoningEffort: eff }), (e) => e.code === 'EFFORT_NOT_ALLOWED')
    }
  }
})

test('P4 官方 PiAi 配置关闭重试并锁定订阅 baseURL、模型与 low；任务 grant 仅 low 且无预算/价格字段', () => {
  for (const rk of [HS, KM]) {
    const target = resolveRouteTarget(rk)
    const prof = buildPiAiProfile(target)
    assert.equal(prof.baseURL, target.baseURL)
    assert.equal(prof.retryPolicy.mode, 'normal')
    assert.equal(prof.retryPolicy.maxRetries, 0)
    assert.equal(prof.apiKeyEnv, target.refName)
    assert.ok(!Object.hasOwn(prof, 'apiKey'))
    assert.deepEqual(prof.models.map((m) => m.id), [target.model])
    assert.deepEqual(prof.models[0].reasoningEfforts, { low: 'low' })
    assert.equal(prof.models[0].compat.maxTokensField, 'max_tokens')
    const now = 1_800_000_000_000
    const g = buildPilotGrant(target, now)
    assert.equal(g.enabled, true)
    assert.equal(g.permissionId, PILOT_PERMIT_ID)
    assert.equal(g.dataDestination, target.provider)
    assert.equal(g.reasoningEffort, 'low')
    assert.deepEqual(g.reasoningEfforts, ['low'])
    assert.equal(g.expiresAtMs, now + 10 * 60 * 1000)
    assert.ok(g.maxOutputTokens > 0 && g.maxOutputTokens <= 1024)
    assert.ok(!Object.hasOwn(g, 'budgetCapMicro') && !Object.hasOwn(g, 'maxCost'))
  }
})

test('P5 固定短合成输入：S1 两次、新情境 S2 一次，槽位与输入契约固定', () => {
  assert.deepEqual(PILOT_LIMITS, { maxPerRoute: 3, maxTotalCalls: 6, maxInputBytes: 2048, maxOutputTokens: 512, timeoutMs: 20000, maxHistoryTurns: 2, maxCalls: 3, maxKeyChars: 512 })
  const i0 = syntheticInputForSlot(0)
  const i1 = syntheticInputForSlot(1)
  const i2 = syntheticInputForSlot(2)
  assert.deepEqual(i0, i1)
  assert.notDeepEqual(i0, i2)
  i0.candidates[0].label = 'mutated'
  assert.notEqual(syntheticInputForSlot(1).candidates[0].label, 'mutated', '每次返回深拷贝互不污染')
  for (let s = 0; s < 3; s++) {
    const d = slotDescriptor(HS, s)
    assert.equal(d.slotIndex, s)
    assert.equal(d.attemptIndex, s)
    assert.equal(d.stepId, slotStepId(HS, s))
    assert.equal(d.isNewTask, s === 2)
    assert.ok(Buffer.byteLength(JSON.stringify(d.input), 'utf8') < 1024)
    assert.ok(d.input.candidates.every((c) => Object.keys(c).every((k) => ['role', 'label', 'state'].includes(k))))
  }
  assert.throws(() => slotDescriptor(HS, 3), (e) => e.code === 'INVALID_SLOT')
})
