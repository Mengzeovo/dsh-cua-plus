import test from 'node:test'
import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import { openReplay, field, confirm } from './kimi-replay.mjs'

test('用户授权的 Kimi Low 不受历史评分影响，唯一提议来自指定订阅', async t => {
  const probe = openReplay({ admitted04: false })
  t.after(probe.close)
  const { manager, task, posts } = probe
  const auth = manager.authorizeTask(task)
  assert.equal(auth.ok, true, auth.code)
  const session = manager.startTask({ ...task, grant: auth.grant })
  assert.equal((await session.judge(field)).proposal?.candidateIndex, 0)
  assert.equal(posts.length, 1)
  assert.equal(posts[0].url, 'https://api.kimi.com/coding/v1/chat/completions')
  assert.equal(posts[0].message.model, 'k3.2-flash')
  assert.equal(posts[0].message.reasoning_effort, 'low')
  assert.equal(probe.fallback(), 0)
})

test('即使有历史成绩和宿主许可，也不代选路线、切换订阅或改档', t => {
  const probe = openReplay({ admitted04: true })
  t.after(probe.close)
  const { manager, task } = probe
  assert.equal(manager.authorizeTask({ ...task, route: undefined }).code, 'ROUTE_NOT_ALLOWED')
  const other = { provider: 'huoshan', model: 'deepseek-v4.1-flash-1214', reasoningEffort: 'low' }
  assert.equal(manager.authorizeTask({ ...task, route: other }).code, 'TASK_NOT_AUTHORIZED')
  const high = { ...task.route, reasoningEffort: 'high' }
  assert.equal(manager.authorizeTask({ ...task, route: high }).code, 'ROUTE_NOT_ALLOWED')
  assert.equal(probe.sessions(), 0)
  assert.equal(probe.posts.length, 0)
  assert.equal(probe.fallback(), 0)
})

test('未评分但已授权的路线失败时只尝试一次，不换线或重放下一判断', async t => {
  const probe = openReplay({ respond() { throw new Error('synthetic transport failure') } })
  t.after(probe.close)
  const { manager, task } = probe
  const auth = manager.authorizeTask(task)
  assert.equal(auth.ok, true, auth.code)
  const session = manager.startTask({ ...task, grant: auth.grant })
  const failure = await session.judge(field)
  assert.equal(failure.code, 'MODEL_STREAM_REJECTED')
  assert.equal(failure.proposal, undefined)
  assert.equal((await session.judge(confirm)).code, 'GRANT_REVOKED')
  assert.deepEqual(session.audit().map(row => row.dedicatedRequests), [1, 0])
  assert.equal(probe.posts.length, 1)
  assert.equal(probe.fallback(), 0)
})

const eventStream = { headers: { 'content-type': 'text/event-stream' } }
function delta(content, last) {
  const frame = { model: 'k3.2-flash', choices: [{ index: 0, delta: { content }, finish_reason: last ? 'stop' : null }] }
  return `data: ${JSON.stringify(frame)}\n\n`
}

test('同一锁定响应拆成多片不会增加取消监听或留下订阅', async t => {
  const counts = []
  for (const n of [1, 24]) {
    let listen
    const probe = openReplay({ respond({ payload, posts }) {
      listen = t.mock.method(posts[0].signal, 'addEventListener')
      const text = JSON.stringify({ action: 'choose', candidateId: payload.candidates[0].candidateId })
      const parts = [...text.slice(0, n - 1), text.slice(n - 1)]
      const body = parts.map((part, i) => delta(part, i === n - 1)).join('')
      return new Response(body + 'data: [DONE]\n\n', eventStream)
    } })
    t.after(probe.close)
    const { manager, task, posts } = probe
    const { grant } = manager.authorizeTask(task)
    const session = manager.startTask({ ...task, grant })
    assert.equal((await session.judge(field)).proposal?.candidateIndex, 0)
    assert.equal(posts.length, 1)
    assert.equal(probe.fallback(), 0)
    assert.equal(getEventListeners(posts[0].signal, 'abort').length, 0)
    counts.push(listen.mock.calls.filter(call => call.arguments[0] === 'abort').length)
  }
  t.diagnostic(`锁定 POST 后的 abort 监听注册（1 片 / 24 片）：${counts.join(' / ')}`)
  assert.equal(counts[1], counts[0])
})

test('锁定回复首片后挂起，取消无需等待下一片，迟到内容不再结算', { timeout: 2000 }, async t => {
  const blocked = Promise.withResolvers()
  const probe = openReplay({ respond({ controller }) {
    const stream = new ReadableStream({
      start(body) { body.enqueue(Buffer.from(delta('{', false))) },
      pull(body) { blocked.resolve({ body, controller }) },
    }, { highWaterMark: 0 })
    return new Response(stream, eventStream)
  } })
  t.after(probe.close)
  const { manager, task, posts } = probe
  const { grant } = manager.authorizeTask(task)
  const session = manager.startTask({ ...task, grant })
  const result = session.judge(field)
  const { body, controller } = await blocked.promise
  controller.abort()
  const cancelled = await result
  assert.equal(cancelled.code, 'TASK_CANCELLED')
  assert.equal(cancelled.proposal, undefined)
  assert.equal(cancelled.dedicatedRequests, 1)
  assert.equal(session.status().inFlight, 0)
  const audit = session.audit()
  assert.equal(audit[0].lateResultDiscarded, true)
  assert.notEqual(audit[0].firstTextMs, null)
  assert.equal(audit[0].cleanup, 'iterator-return-requested')
  body.enqueue(Buffer.from(delta('"action":"stop"}', true) + 'data: [DONE]\n\n'))
  body.close()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(session.audit(), audit)
  assert.equal(posts.length, 1)
  assert.equal(getEventListeners(posts[0].signal, 'abort').length, 0)
  assert.equal(probe.fallback(), 0)
})
