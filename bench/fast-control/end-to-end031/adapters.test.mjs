import test from 'node:test'
import assert from 'node:assert/strict'
import { createMeter } from './meter.mjs'

const SHA = 'abcdef0123456789abcdef0123456789abcdef01'

function fakeCtx() {
  const listeners = new Map()
  return {
    listeners,
    on(event, fn, opts) {
      if (!listeners.has(event)) listeners.set(event, [])
      const entry = { fn, opts, active: true }
      listeners.get(event).push(entry)
      return () => { entry.active = false }
    },
    emit(event, ...args) {
      for (const e of listeners.get(event) ?? []) if (e.active) e.fn(...args)
    },
    waterfallStream(options, terminal) {
      const list = (listeners.get('llm/stream') ?? []).filter((e) => e.active)
      if (!list.length) return terminal(options)
      let idx = -1
      const run = (i, opts) => {
        if (i <= idx) throw new Error('next() called twice')
        idx = i
        if (i < list.length) return list[i].fn(opts, (o) => run(i + 1, o ?? opts))
        return terminal(opts)
      }
      return run(0, options)
    },
  }
}

async function collect(iterable, onItem) {
  const out = []
  for await (const item of iterable) {
    out.push(item)
    if (onItem) onItem(item)
  }
  return out
}

function meterWith(overrides = {}) {
  return createMeter({ batchId: 'b1', version: SHA, taskId: 't1', clockId: 'ck', ...overrides })
}

test('attachLlmStream: main/aux classification, chunks never counted as requests, provider/model/prompt never logged', async () => {
  let tick = 0
  const m = meterWith({ clock: () => (tick += 5) })
  const ctx = fakeCtx()
  const dispose = m.attachLlmStream(ctx, {
    isAgentLoopRequest: (o) => o.loop === true,
  })
  assert.equal(typeof dispose, 'function')
  assert.equal(ctx.listeners.get('llm/stream')[0].opts.global, true)

  const stream = ctx.waterfallStream(
    { loop: true, sessionId: 'sess-main', provider: 'secret-provider-xyz', model: 'secret-model-abc', system: '机密系统提示', messages: [{ content: '机密用户消息' }] },
    () => (async function* () {
      yield { type: 'text-delta', text: 'SECRET_CHUNK_TEXT' }
      yield { type: 'text-delta', text: 'more secret text' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    })(),
  )
  const chunks = await collect(stream)
  assert.equal(chunks.length, 3, 'stream passthrough unchanged')
  const sum = m.summary()
  assert.equal(sum.mainLogicalRequests, 1)
  assert.equal(sum.model.logical.chunksTotal, 3)
  assert.equal(sum.model.logical.completed, 1)
  assert.equal(sum.mainActualSends, null)
  assert.equal(sum.model.byRole.main.observedCompleteResponses, 0)
  const json = JSON.stringify(m.snapshot())
  for (const s of ['secret-provider-xyz', 'secret-model-abc', 'SECRET_CHUNK_TEXT', '机密系统提示', '机密用户消息']) {
    assert.equal(json.includes(s), false, 'leaked ' + s)
  }
})

test('attachLlmStream: finish error, max-tokens, thrown failure, early return and abort are honest terminal states', async () => {
  let tick = 0
  const m = meterWith({ clock: () => (tick += 10) })
  const ctx = fakeCtx()
  m.attachLlmStream(ctx, { isAgentLoopRequest: () => true })

  // Adapter converts error into finish chunk instead of throwing (real dsh-llm behavior)
  await collect(ctx.waterfallStream({}, () => (async function* () {
    yield { type: 'text-delta', text: 'partial' }
    yield { type: 'finish', reason: { kind: 'error', failure: { message: '供应商正文含 sk-secret-err' } } }
  })()))

  // max-tokens truncated response
  await collect(ctx.waterfallStream({}, () => (async function* () {
    yield { type: 'finish', reason: { kind: 'max-tokens' } }
  })()))

  // Throwing failure must propagate
  await assert.rejects(() => collect(ctx.waterfallStream({}, () => (async function* () {
    yield { type: 'text-delta' }
    throw new Error('boom secret-network-detail')
  })())), /boom secret-network-detail/)

  // Early break calls upstream return and records abandoned
  let upstreamReturned = false
  const s4 = ctx.waterfallStream({}, () => (async function* () {
    try {
      yield { type: 'text-delta' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    } finally { upstreamReturned = true }
  })())
  for await (const c of s4) { if (c.type === 'text-delta') break }
  assert.equal(upstreamReturned, true)

  // Aborted signal failure -> cancelled
  const ac = new AbortController()
  ac.abort()
  await assert.rejects(() => collect(ctx.waterfallStream({ signal: ac.signal }, () => (async function* () {
    const e = new Error('aborted'); e.name = 'AbortError'; throw e
  })())))

  const sum = m.summary()
  assert.equal(sum.model.logical.total, 5)
  assert.equal(sum.model.logical.completed, 0)
  assert.equal(sum.model.logical.failed, 2) // finish error + thrown error
  assert.equal(sum.model.logical.cancelled, 1)
  assert.equal(sum.model.logical.finishReasons['max-tokens'], 1)
  assert.equal(sum.model.logical.finishReasons.error, 1)
  const ends = m.snapshot().events.filter((e) => e.kind === 'model-attempt-end')
  const maxTokEnd = ends.find((e) => e.finishReasonKind === 'max-tokens')
  assert.equal(maxTokEnd.logicalComplete, false)
  const json = JSON.stringify(m.snapshot())
  assert.equal(json.includes('sk-secret-err'), false)
  assert.equal(json.includes('boom secret-network-detail'), false)
})

test('session events map safely with deterministic dedupe and attachSession disposer; retries separated from sends', () => {
  let tick = 100
  const m = meterWith({ clock: () => (tick += 10) })
  const ctx = fakeCtx()
  const session = { id: 'sess-1' }
  const dispose = m.attachSession(ctx, session)
  ctx.emit('session/event', session, { seq: 10, time: Date.now(), type: 'tool/call', data: { turn: 1, step: 1, callId: 'call-1', name: 'cua_fast_form', arguments: '{"value":"超机密字段值"}' } })
  ctx.emit('session/event', session, { seq: 11, time: Date.now(), type: 'llm/retry', data: { retryId: 'r1', turn: 1, step: 1, retry: 1, maxRetries: 3, failure: { message: 'secret-failure-text' } } })
  // Same session event observed a second time (e.g. live hook + imported log): dedup by session id + seq
  m.observeSessionEvent(session, { seq: 10, type: 'tool/call', data: { callId: 'call-1', name: 'cua_fast_form', turn: 1, step: 1 } })
  ctx.emit('session/event', session, { seq: 12, time: Date.now(), type: 'tool/result', data: { turn: 1, step: 1, message: { callId: 'call-1', isError: false, content: [{ type: 'text', text: '机密工具回执正文' }] } } })
  ctx.emit('session/event', session, { seq: 13, time: Date.now(), type: 'llm/retry-started', data: { retryId: 'r1', turn: 1, step: 1, retry: 1 } })

  const sum = m.summary()
  assert.equal(sum.tools.started, 1)
  assert.equal(sum.tools.ended, 1)
  const tStart = m.snapshot().events.find(e => e.kind === 'tool-start').at
  const tEnd = m.snapshot().events.find(e => e.kind === 'tool-end').at
  assert.equal(sum.toolUnionMs, tEnd - tStart)
  assert.equal(sum.retriesScheduled, 1)
  assert.equal(sum.retriesStarted, 1)
  assert.equal(sum.mainActualSends, null)
  assert.equal(sum.duplicatesIgnored, 1)
  const json = JSON.stringify(m.snapshot())
  for (const s of ['超机密字段值', '机密工具回执正文', 'secret-failure-text', 'arguments', 'content']) {
    assert.equal(json.includes(s), false, 'leaked ' + s)
  }

  dispose()
  ctx.emit('session/event', session, { seq: 14, type: 'tool/call', data: { callId: 'call-after-dispose', name: 'x' } })
  assert.equal(m.summary().tools.started, 1)
})
