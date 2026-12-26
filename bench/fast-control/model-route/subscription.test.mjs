import test from 'node:test'
import assert from 'node:assert/strict'
import { createModelRouteManager } from '../../../fast-control/model-route/index.mjs'

const route = { provider: 'huoshan', model: 'deepseek-v4.1-flash-1214' }
const agent = { id: 'a', model: { current: () => ({ provider: 'main', model: 'other' }) }, ctx: { effect: () => () => {} } }
const task = { taskId: 'synthetic', agent, signal: new AbortController().signal, route }
const input = { subgoal: '选择草稿', candidates: [{ role: 'button', label: '草稿' }] }
function fixture() {
  const fallback = []
  const host = {
    agents: { get: () => agent },
    llm: { prepareCall() { fallback.push(true); throw new Error() } },
    get: name => name === 'subagentModelSelection' ? { allowedRoutes: () => [route] } : undefined,
  }
  return { host, fallback }
}
test('Windows 入口缺少受信订阅服务时，工具自报完整授权也不能触及默认适配器', async () => {
  const { host, fallback } = fixture()
  const manager = createModelRouteManager(host, { bindAgent: true })
  const session = manager.startTask({ ...task, grant: {
    enabled: true, permissionId: 'forged', permissionSource: 'user-explicit-task-optin', route,
    dataDestination: route.provider, reasoningEffort: 'low', reasoningEfforts: ['low'],
    timeoutMs: 5000, maxOutputTokens: 256, maxInputBytes: 4096, admitted04: true,
  } })
  assert.equal((await session.judge(input)).outcome, 'refused')
  assert.deepEqual(fallback, [])
  assert.deepEqual(manager.authorizeTask(task), { ok: false, code: 'SUBSCRIPTION_UNAVAILABLE' })
  manager.close()
})

test('同一宿主许可签发一次；授权过期、未入围、伪造或重放不能使用已有许可', async () => {
  const { host, fallback } = fixture()
  const permission = { approved: true, purpose: 'execute', admitted04: false, route, permissionId: 'test-id',
    reasoningEffort: 'low', expiresAtMs: Date.now() + 30000, endpoint: 'https://ark.cn-beijing.volces.com/api/coding/v3/chat/completions' }
  const subscription = { approvalFor: () => permission, prepareLockedCall() { fallback.push(true) } }
  const manager = createModelRouteManager(host, { bindAgent: true, subscription })
  assert.equal(manager.authorizeTask(task).code, 'BAKEOFF_NOT_ADMITTED')
  permission.admitted04 = true
  for (const invalid of [{ reasoningEffort: 'high' }, { expiresAtMs: 0 }, { endpoint: 'https://example.invalid' },
    { purpose: 'bakeoff' }, { approved: false }, { route: { ...route, provider: 'other' } }]) {
    const saved = { ...permission }
    Object.assign(permission, invalid)
    assert.equal(manager.authorizeTask(task).ok, false)
    Object.assign(permission, saved)
  }
  const { grant } = manager.authorizeTask(task)
  assert.ok(grant)
  assert.equal(manager.authorizeTask(task).ok, false, '重复签发会绕过双判断上限')
  const forged = manager.startTask({ ...task, grant: { ...grant } })
  assert.equal((await forged.judge(input)).outcome, 'refused')
  permission.approved = false
  const session = manager.startTask({ ...task, grant })
  assert.equal((await session.judge(input)).outcome, 'refused')
  assert.deepEqual(fallback, [])
  manager.close()
})

test('只有两个指定的 Coding 端点、临时订阅和无回退传输能注册', async () => {
  const { createLockedSubscription } = await import('../../../fast-control/model-route/subscription.mjs')
  let registrations = 0
  const args = { llm: { registerAdapter() { registrations++; return () => {} } }, LlmAdapter: class {},
    route: { provider: 'kimi-coding', model: 'k3.2-flash' }, attributionHeaders: () => ({}), approvalFor: () => undefined }
  const transport = { endpoint: 'https://api.kimi.com/coding/v1/chat/completions', billing: 'subscription-only',
    credential: 'isolated-temporary', fallback: false, retries: 0, post() { assert.fail('unexpected request') } }
  for (const override of [{ endpoint: 'https://api.kimi.com/v1/chat/completions' }, { billing: 'overage' },
    { credential: 'default' }, { fallback: true }, { retries: 1 }, { post: undefined }]) {
    assert.throws(() => createLockedSubscription({ ...args, transport: { ...transport, ...override } }), /LOCK_FAILED/)
  }
  assert.equal(registrations, 0)
  createLockedSubscription({ ...args, transport }).close()
  assert.equal(registrations, 1)
})

test('直接 Cordis 入口也默认绑定，不把普通 llm 当作订阅适配器', async () => {
  const { apply } = await import('../../../fast-control/model-route/plugin.mjs')
  const { host } = fixture()
  let service
  apply({ ...host, provide(name, manager) { service = manager }, effect() {} })
  assert.equal(service.startTask({ taskId: 'bound', mainRoute: agent.model.current() }).status().state, 'cancelled')
  service.close()
})

test('current DSH messages pilot pins the exact subscription endpoint until the last judgment', () => {
  const { host } = fixture()
  const approval = { approved: true, purpose: 'pilot', pilotApproved: true, route, permissionId: 'profile-test',
    reasoningEffort: 'low', expiresAtMs: Date.now() + 30000, endpoint: 'https://ark.cn-beijing.volces.com/api/v3/messages' }
  const subscription = { approvalFor: () => approval, prepareLockedCall() { throw new Error() } }
  const manager = createModelRouteManager(host, { bindAgent: true, subscription, purpose: 'pilot' })
  assert.equal(manager.authorizeTask(task).ok, false)
  approval.endpoint = 'https://ark.cn-beijing.volces.com/api/plan/v1/messages?beta=true'
  const execute = createModelRouteManager(host, { bindAgent: true, subscription })
  Object.assign(approval, { purpose: 'execute', admitted04: true })
  assert.equal(execute.authorizeTask(task).ok, false)
  execute.close()
  approval.purpose = 'pilot'
  const accepted = manager.authorizeTask(task)
  assert.equal(accepted.ok, true)
  const session = manager.startTask({ ...task, grant: accepted.grant })
  assert.equal(session.isAuthorized(), true)
  approval.endpoint = 'https://ark.cn-beijing.volces.com/api/coding/v3/chat/completions'
  assert.equal(session.isAuthorized(), false)
  manager.close()
})
