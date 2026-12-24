import test from 'node:test'
import assert from 'node:assert/strict'
import { createSlotEgressGuard, classifyStepVerification } from '../../../../fast-control/model-route/pilot/egress.mjs'
import { resolveRouteTarget, PILOT_LIMITS } from '../../../../fast-control/model-route/pilot/plan.mjs'

const HS = resolveRouteTarget('huoshan/deepseek-v4.1-flash-1214')
const KM = resolveRouteTarget('kimi-coding/k3.2-flash')
function goodBody(target, over = {}) {
  return JSON.stringify({
    model: target.model, stream: true, reasoning_effort: 'low', max_tokens: PILOT_LIMITS.maxOutputTokens,
    ...(target.provider === 'huoshan' ? { thinking: { type: 'enabled' } } : {}),
    messages: [{ role: 'user', content: [{ type: 'text', text: 'synthetic' }] }],
    ...over,
  })
}
function sseWithModel(modelId) {
  const chunks = []
  if (modelId !== undefined) chunks.push(`data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', model: modelId, choices: [{ index: 0, delta: { content: '{' } }] })}`)
  chunks.push(`data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', model: modelId, choices: [{ index: 0, delta: { content: '}' }, finish_reason: 'stop' }] })}`)
  return new Response(chunks.join('\n\n') + '\n\ndata: [DONE]\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } })
}
async function drain(res) { let s = ''; for await (const c of res.body) s += Buffer.from(c).toString('utf8'); return s }

test('E1 每个已预留槽最多放行一次实际 HTTP 请求：第二次调用（重试模拟）在本地拦截且绝不触网', async () => {
  const net = []
  const g = createSlotEgressGuard({ target: HS, fetchImpl: async (url, init) => { net.push({ url, init }); return sseWithModel(HS.model) } })
  g.beginSlot('pilot-v1:s0')
  const r1 = await g.fetch('https://ark.cn-beijing.volces.com/api/coding/v3/chat/completions', { method: 'POST', redirect: 'follow', body: goodBody(HS) })
  assert.equal(net.length, 1)
  assert.equal(net[0].init.method, 'POST')
  assert.equal(net[0].init.redirect, 'error', '必须向下传 redirect:error')
  const text = await drain(r1)
  assert.ok(text.includes('chat.completion.chunk'), '流内容原样转发不被截留')
  await assert.rejects(g.fetch('https://ark.cn-beijing.volces.com/api/coding/v3/chat/completions', { method: 'POST', body: goodBody(HS) }), (e) => e.code === 'PILOT_SLOT_REQUEST_CAP')
  assert.equal(net.length, 1, '第二次请求未到底层 fetch')
  g.endSlot('pilot-v1:s0')
  const obs = g.observe('pilot-v1:s0')
  assert.equal(obs.httpAttempts, 1)
  assert.equal(obs.blockedExtraFetches, 1, '拦截次数被观测记录')
  assert.equal(obs.httpStatus, 200)
  assert.equal(obs.returnedModel, HS.model)
  assert.equal(obs.requestConfigVerified, true)
  await assert.rejects(g.fetch('https://ark.cn-beijing.volces.com/api/coding/v3/chat/completions', { method: 'POST', body: goodBody(HS) }), (e) => e.code === 'PILOT_SLOT_REQUEST_CAP', '槽外调用也拒绝')
})

test('E2 强制 POST 与 redirect:error：显式 GET/DELETE 或 init 未带 method 的最终出站行为', async () => {
  const net = []
  const g = createSlotEgressGuard({ target: KM, fetchImpl: async (url, init) => { net.push(init); return sseWithModel(KM.model) } })
  g.beginSlot('s-km')
  await assert.rejects(g.fetch('https://api.kimi.com/coding/v1/chat/completions', { method: 'GET', body: goodBody(KM) }), (e) => e.code === 'PILOT_EGRESS_METHOD_BLOCKED')
  assert.equal(net.length, 0, 'GET 在本地被拦截且已消耗该槽唯一请求机会')
  g.endSlot('s-km')
})

test('E3 缺失/不可解析 body、意外 model、非 low 档位、非 512 上限、工具或函数或图片内容一律阻断且零触网', async () => {
  const badBodies = [
    undefined, '', 'not-json{', '[]', 'null',
    goodBody(HS, { model: 'other-model' }),
    goodBody(HS, { reasoning_effort: 'high' }),
    goodBody(HS, { reasoning_effort: undefined }),
    goodBody(HS, { max_tokens: 1024 }),
    goodBody(HS, { max_tokens: 64 }),
    goodBody(HS, { tools: [] }),
    goodBody(HS, { tools: [{ type: 'function' }] }),
    goodBody(HS, { tool_choice: 'auto' }),
    goodBody(HS, { thinking: { type: 'disabled' } }),
    goodBody(HS, { stream: false }),
    goodBody(HS, { messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'x' } }] }] }),
  ]
  let idx = 0
  for (const b of badBodies) {
    const net = []
    const g = createSlotEgressGuard({ target: HS, fetchImpl: async () => { net.push(1); return sseWithModel(HS.model) } })
    const id = 'slot-bad-' + (idx++)
    g.beginSlot(id)
    await assert.rejects(g.fetch('https://ark.cn-beijing.volces.com/api/coding/v3/chat/completions', { method: 'POST', body: b }), (e) => typeof e.code === 'string' && e.code.startsWith('PILOT_'))
    assert.equal(net.length, 0, '坏请求体绝不出网')
    g.endSlot(id)
    assert.equal(g.observe(id).requestConfigVerified, false)
    assert.equal(g.observe(id).httpAttempts, 0)
  }
})

test('E4 错 URL 或重定向目标 URL 一律本地阻断；307 响应透传不跟跳', async () => {
  const net = []
  const g = createSlotEgressGuard({ target: HS, fetchImpl: async (url, init) => { net.push({ url, init }); return new Response('redirect', { status: 307, headers: { location: 'https://ark.cn-beijing.volces.com/api/v3/chat/completions' } }) } })
  g.beginSlot('s-redir')
  await assert.rejects(g.fetch('https://ark.cn-beijing.volces.com/api/v3/chat/completions', { method: 'POST', body: goodBody(HS) }), (e) => e.code === 'PILOT_EGRESS_URL_BLOCKED')
  assert.equal(net.length, 0, '按量 /api/v3 绝不被请求')
  g.endSlot('s-redir')
  const g2 = createSlotEgressGuard({ target: HS, fetchImpl: async () => new Response('', { status: 302, headers: { location: 'https://example.com/' } }) })
  g2.beginSlot('s302')
  const r = await g2.fetch('https://ark.cn-beijing.volces.com/api/coding/v3/chat/completions', { method: 'POST', body: goodBody(HS) })
  assert.equal(r.status, 302)
  await drain(r)
  g2.endSlot('s302')
  assert.equal(g2.observe('s302').httpStatus, 302)
})

test('E5 响应 model 观测区分：匹配、不匹配、缺失/无法证明；verification 分类诚实区分', async () => {
  // 缺 model 字段
  const g = createSlotEgressGuard({ target: HS, fetchImpl: async () => {
    const r = new Response('data: {"id":"x","choices":[{"index":0,"delta":{"content":"hi"}}]}\n\ndata: [DONE]\n\n', { status: 200 })
    return r
  } })
  g.beginSlot('s-nomodel')
  const r = await g.fetch('https://ark.cn-beijing.volces.com/api/coding/v3/chat/completions', { method: 'POST', body: goodBody(HS) })
  await drain(r)
  g.endSlot('s-nomodel')
  const obs = g.observe('s-nomodel')
  assert.equal(obs.returnedModel, null, '未观测到响应 model 时返回 null（未知）')
  assert.equal(classifyStepVerification({ outcome: 'proposal', ...obs }, HS.model), 'unknown-model')

  assert.equal(classifyStepVerification({ outcome: 'proposal', httpAttempts: 1, httpStatus: 200, returnedModel: 'other', requestConfigVerified: true }, HS.model), 'model-mismatch')
  assert.equal(classifyStepVerification({ outcome: 'proposal', httpAttempts: 1, httpStatus: 200, returnedModel: HS.model, requestConfigVerified: true }, HS.model), 'confirmed-response')
  assert.equal(classifyStepVerification({ outcome: 'failed', httpAttempts: 1, httpStatus: 200, returnedModel: HS.model, requestConfigVerified: true }, HS.model), 'model-seen-unusable')
  assert.equal(classifyStepVerification({ outcome: 'failed', httpAttempts: 1, httpStatus: 429, returnedModel: null, requestConfigVerified: true }, HS.model), 'http-failure')
  assert.equal(classifyStepVerification({ outcome: 'failed', httpAttempts: 1, httpStatus: null, networkError: true, requestConfigVerified: true }, HS.model), 'network-failure')
  assert.equal(classifyStepVerification({ outcome: 'refused', httpAttempts: 0, httpStatus: null }, HS.model), 'not-dispatched-refused')
  assert.equal(classifyStepVerification({ outcome: 'cancelled', httpAttempts: 0, httpStatus: null }, HS.model), 'not-dispatched-cancelled')
})
