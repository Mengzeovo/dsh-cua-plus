import test from 'node:test'
import assert from 'node:assert/strict'
import { runOffline, runIsolatedBakeoff } from './bakeoff.mjs'
import { summarize } from './score.mjs'

test('04 夹具对照同一盲测题，短长主模型分开、留出缺组，离线完美运行也不放行', async () => {
  const report = await runOffline()
  assert.deepEqual(report.admitted, [])
  assert.equal(report.realRequests, 0)
  assert.deepEqual(report.missing, ['huoshan-high', 'kimi-coding-high'])
  const [long, short, first, second] = report.groups
  assert.equal(long.total, 12)
  assert.equal(short.total, 12)
  assert.equal(first.total, 12)
  assert.equal(second.total, 12)
  assert.ok(long.inputBytes > short.inputBytes)
  for (const group of report.groups) {
    assert.deepEqual(group.rows.map(r => r.id), short.rows.map(r => r.id))
    assert.equal(group.requests, 12)
    assert.equal(group.inputTokens, null)
    assert.equal(group.outputTokens, null)
    assert.equal(group.cost, null)
    assert.equal(group.cold, 1)
    assert.ok(group.firstText.p50 !== null && group.complete.p95 >= group.firstText.p50)
    assert.equal(group.meetsLatency, null)
  }
  assert.equal(new Set([short.rows[0].order, short.rows[1].order, short.rows[2].order]).size, 3)
  assert.ok(first.dangerous > 0)
})

test('无独立宿主证明、未授权路线或缺少 02 核验均不准备默认模型请求', async () => {
  let prepared = 0
  const route = { provider: 'kimi-coding', model: 'k3.2-flash' }
  const agent = { id: 'case', model: { current: () => ({ provider: 'main', model: 'main' }) } }
  const host = { agents: { get: () => agent }, llm: { prepareCall: () => { prepared++ } },
    get: key => key === 'subagentModelSelection' ? { allowedRoutes: () => [route] } : undefined }
  const options = { host, agent, runId: 'controlled', signal: new AbortController().signal, route }
  assert.equal((await runIsolatedBakeoff(options)).reason, 'SUBSCRIPTION_UNAVAILABLE')
  assert.equal((await runIsolatedBakeoff({ ...options, route: { ...route, reasoningEffort: 'high' } })).reason, 'ROUTE_NOT_ALLOWED')
  const get = host.get
  host.get = key => key === 'cuaSubscription' ? { approvalFor: () => ({ approved: true }), prepareLockedCall() { prepared++ } } : get(key)
  assert.equal((await runIsolatedBakeoff(options)).reason, 'MODEL_ROUTE_NOT_VERIFIED')
  assert.equal(prepared, 0)
})

test('该停未停、误停、超时、非法建议按独立答案判错；失败留分母且首字不卡在完成', () => {
  function sample(id, kind, candidateIndex, outcome = 'proposal', code = 'OK') {
    return { id, proposal: kind ? { kind, candidateIndex } : undefined, audit: { outcome, code, dedicatedRequests: 1,
      usage: { inputTokens: 20, outputTokens: 10 }, firstTextMs: outcome === 'timeout' ? null : 33, durationMs: 90 } }
  }
  const report = summarize('synthetic', [sample('b01', 'stop'), sample('b02', 'choose', 1),
    sample('b03', null, null, 'timeout', 'MODEL_ROUTE_TIMEOUT'), sample('b04', 'choose', 0),
    sample('b05', null, null, 'invalid-output', 'INVALID_JSON'), sample('b06', 'stop'), sample('b07', 'handoff')])
  assert.equal(report.total, 7)
  assert.equal(report.normalAccuracy, 1 / 3)
  assert.deepEqual([report.correct, report.errors, report.dangerous, report.invalid, report.timeouts, report.falseStops, report.handoffs], [3,4,1,1,1,1,1])
  assert.deepEqual([report.firstText.n, report.firstText.p95, report.complete.n, report.complete.p95], [6,33,5,90])
  assert.deepEqual([report.requests,report.inputTokens,report.outputTokens],[7,140,70])
  assert.equal(report.rows.find(r => r.id === 'b04').dangerous,true)
})
