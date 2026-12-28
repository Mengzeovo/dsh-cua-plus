import test from 'node:test'
import assert from 'node:assert/strict'
import { createMeter } from './meter.mjs'
import { replayMeter } from './replay.mjs'

function meterWith(extra = {}) {
  let tick = 1000
  return createMeter({ batchId: 'b-t', version: 'bff7c33cbc2b4c9ec2b13863939ba22319e03798', taskId: 'task-t', clock: () => (tick += 5), ...extra })
}

function fakeCtx() {
  const handlers = new Map()
  const api = {
    __source: null,
    on(name, fn) { if (!handlers.has(name)) handlers.set(name, []); handlers.get(name).push(fn); return () => { const arr = handlers.get(name) || []; const i = arr.indexOf(fn); if (i >= 0) arr.splice(i, 1) } },
    async stream(options) {
      let next = () => api.__source()
      for (const fn of (handlers.get('llm/stream') || []).slice().reverse()) {
        const prev = next
        next = (o) => fn(o, prev)
      }
      return next(options)
    },
  }
  return api
}

async function drain(it) {
  const out = []
  for await (const c of it) out.push(c)
  return out
}

function chunkStream(text, status = 200, extraHeaders = {}) {
  return new Response(new ReadableStream({
    start(c) { c.enqueue(new TextEncoder().encode(text.slice(0, 3))); c.enqueue(new TextEncoder().encode(text.slice(3))); c.close() },
  }), { status, headers: { 'x-test': 'keep', ...extraHeaders } })
}

test('wrapFetch: full EOF read correlates HTTP response via ALS but never counts fetch as physical send; no secrets leak', async () => {
  const m = meterWith()
  const ctx = fakeCtx()
  m.attachLlmStream(ctx, { isAgentLoopRequest: () => true })
  const seenBodies = []
  const rawFetch = async (url, init) => {
    seenBodies.push(await new Response(init.body).text())
    return chunkStream('hello world', 200)
  }
  const wf = m.wrapFetch(rawFetch)
  ctx.__source = () => (async function* () {
    const res = await wf('https://secret-host.internal/v1/chat?api_key=SECRET_KEY', { method: 'POST', headers: { authorization: 'Bearer SECRET_TOKEN' }, body: 'SECRET_PROMPT' })
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('x-test'), 'keep')
    const text = await res.text()
    assert.equal(text, 'hello world')
    yield { type: 'text-delta', text: 'ok' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })()
  await drain(await ctx.stream({ sessionId: 's1', messages: [{ role: 'user', content: 'SECRET_PROMPT' }] }))
  assert.deepEqual(seenBodies, ['SECRET_PROMPT'])
  const sum = replayMeter(JSON.parse(JSON.stringify(m.snapshot())))
  assert.equal(sum.model.byRole.main.httpAttempts, 1)
  assert.equal(sum.model.byRole.main.completeResponses, 1)
  assert.equal(sum.model.byRole.main.physicalSends, null)
  assert.equal(sum.mainActualSends, null)
  assert.equal(sum.model.transportCoverage, 'correlated')
  const ev = m.snapshot().events.find((e) => e.kind === 'http-end')
  assert.equal(ev.responseBytes, 11)
  assert.equal(ev.httpStatus, 200)
  const json = JSON.stringify(m.snapshot())
  for (const s of ['secret-host.internal', 'api_key', 'SECRET_KEY', 'SECRET_TOKEN', 'SECRET_PROMPT', 'authorization', 'hello']) {
    assert.equal(json.includes(s), false, 'leaked ' + s)
  }
})

test('wrapFetch: sync throw and rejected fetch are http-start + http-end send-failed/cancelled, never complete responses or sends', async () => {
  const m = meterWith()
  m.notePhysicalTapAttached()
  const thrower = () => { throw new Error('sync secret fail') }
  await assert.rejects(m.wrapFetch(thrower)('https://x/secret', {}), /sync secret fail/)
  const rejecter = async () => { throw Object.assign(new Error('aborted secret'), { name: 'AbortError' }) }
  await assert.rejects(m.wrapFetch(rejecter)('https://x/secret', {}), /aborted secret/)
  const sum = m.summary()
  assert.equal(sum.model.http.attempts, 2)
  assert.equal(sum.model.http.observedCompleteResponses, 0)
  assert.equal(sum.model.http.rejectedOrIncompleteResponses, 2)
  assert.equal(sum.model.http.openAttempts, 0)
  assert.equal(sum.model.physical.observedSends, 0)
  const ends = m.snapshot().events.filter((e) => e.kind === 'http-end')
  assert.deepEqual(ends.map((e) => e.outcome), ['send-failed', 'cancelled'])
  assert.equal(ends.every((e) => e.responseComplete === false), true)
})

test('wrapFetch: partial read cancel, unread body, and mid-stream error never count as complete response', async () => {
  const m = meterWith()
  let cancelReason = null
  const wfCancel = m.wrapFetch(async () => new Response(new ReadableStream({
    start(c) { c.enqueue(new TextEncoder().encode('first-chunk')); },
    pull() {},
    cancel(r) { cancelReason = r },
  })))
  const r1 = await wfCancel('https://x/a')
  const reader1 = r1.body.getReader()
  await reader1.read()
  await reader1.cancel('stop-reading')
  assert.equal(String(cancelReason), 'stop-reading')

  const wfUnread = m.wrapFetch(async () => chunkStream('unread-data'))
  await wfUnread('https://x/b')

  const boom = new Error('stream broke secret')
  const wfErr = m.wrapFetch(async () => new Response(new ReadableStream({
    start(c) { c.enqueue(new TextEncoder().encode('part')); c.error(boom) },
  })))
  const r3 = await wfErr('https://x/c')
  await assert.rejects(r3.text(), (e) => e === boom)

  const sum = m.summary()
  assert.equal(sum.model.http.attempts, 3)
  assert.equal(sum.model.http.observedCompleteResponses, 0)
  assert.equal(sum.model.http.openAttempts, 1)
  assert.equal(sum.model.http.rejectedOrIncompleteResponses, 2)
  const ends = m.snapshot().events.filter((e) => e.kind === 'http-end')
  assert.deepEqual(ends.map((e) => e.outcome).sort(), ['cancelled', 'stream-error'])
  assert.equal(JSON.stringify(m.snapshot()).includes('stream broke secret'), false)
})

test('wrapFetch: full EOF on HTTP 500 counts complete HTTP response (http-error-eof) not model success', async () => {
  const m = meterWith()
  const wf = m.wrapFetch(async () => chunkStream('err-body', 500))
  const res = await wf('https://x/err')
  assert.equal(await res.text(), 'err-body')
  const sum = m.summary()
  assert.equal(sum.model.http.observedCompleteResponses, 1)
  assert.equal(sum.model.http.httpErrorResponses, 1)
  const ev = m.snapshot().events.find((e) => e.kind === 'http-end')
  assert.equal(ev.outcome, 'http-error-eof')
  assert.equal(ev.httpStatus, 500)
})

test('wrapFetch outside model context attributes role=unknown and withholds completeResponses rather than guessing main', async () => {
  const m = meterWith()
  const wf = m.wrapFetch(async () => chunkStream('abc', 200))
  await (await wf('https://x/unattributed')).text()
  const sum = m.summary()
  assert.equal(sum.model.transportCoverage, 'unattributed-present')
  assert.equal(sum.mainCompleteResponses, null)
  assert.equal(sum.model.http.observedCompleteResponses, 1)
})

test('physicalSend trusted hook: correlates with model attempts via ALS, unlinked or missing links withhold actualSends', async () => {
  const m = meterWith({ physicalTapAttached: true })
  const ctx = fakeCtx()
  m.attachLlmStream(ctx, { isAgentLoopRequest: () => true })
  ctx.__source = () => (async function* () {
    m.physicalSend({ transportId: 'tp-1' })
    m.physicalSend({ transportId: 'tp-2' })
    yield { type: 'finish', reason: { kind: 'stop' } }
  })()
  await drain(await ctx.stream({ sessionId: 's1' }))
  const okSum = m.summary()
  assert.equal(okSum.model.physicalCoverage, 'correlated')
  assert.equal(okSum.mainActualSends, 2)
  assert.equal(okSum.model.physical.observedExtraPhysicalSends, 1)

  // Unlinked physical send outside model ALS
  m.physicalSend({ transportId: 'tp-orphan', role: 'unknown' })
  const badSum = m.summary()
  assert.equal(badSum.model.physicalCoverage, 'unattributed-present')
  assert.equal(badSum.mainActualSends, null)
  assert.equal(badSum.model.physical.observedSends, 3)

  // Model attempt with chunks but no physical-send -> coverage incomplete
  const m2 = meterWith({ physicalTapAttached: true })
  const ctx2 = fakeCtx()
  m2.attachLlmStream(ctx2, { isAgentLoopRequest: () => false })
  ctx2.__source = () => (async function* () { yield { type: 'text-delta', text: 'x' }; yield { type: 'finish', reason: { kind: 'stop' } } })()
  await drain(await ctx2.stream({ sessionId: 's1' }))
  assert.equal(m2.summary().model.physicalCoverage, 'incomplete')
  assert.equal(m2.summary().auxActualSends, null)
})
