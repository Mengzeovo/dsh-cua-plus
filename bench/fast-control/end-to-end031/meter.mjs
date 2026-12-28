import crypto from 'node:crypto'
import { AsyncLocalStorage } from 'node:async_hooks'
import { METER_SCHEMA_VERSION, replayMeter } from './replay.mjs'

export { METER_SCHEMA_VERSION }

let customClockCounter = 0

const ROLES = new Set(['main', 'aux', 'stub', 'unknown'])
const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/
const SAFE_TOKEN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,63}$/
const SAFE_CODE = /^[A-Z0-9_-]{1,64}$/
const SAFE_KEY = /^[A-Za-z][A-Za-z0-9_.-]{0,32}$/

function hash16(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest('hex').slice(0, 16)
}

export function safeId(value) {
  if (typeof value !== 'string' || !value) return undefined
  return SAFE_ID.test(value) ? value : 'sha256:' + hash16(value)
}

function safeEnum(value, allowed, fallback) {
  return typeof value === 'string' && allowed.includes(value) ? value : fallback
}

function safeToken(value) {
  return typeof value === 'string' && SAFE_TOKEN.test(value) ? value : undefined
}

function safeCode(value) {
  return typeof value === 'string' && SAFE_CODE.test(value) ? value : undefined
}

function nonNegInt(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

function nonNegNum(value) {
  return Number.isFinite(value) && value >= 0 ? value : undefined
}

function assign(target, key, value) {
  if (value !== undefined) target[key] = value
}

const KNOWN_KINDS = new Set([
  'user-initiated', 'driver-start', 'task-accepted',
  'binding-start', 'binding-end',
  'action', 'action-start', 'action-end',
  'tool-start', 'tool-end',
  'program-start', 'program-end',
  'handoff', 'notification',
  'cleanup-start', 'cleanup-end',
  'process-release-start', 'process-released', 'process-exit',
  'final-answer', 'cancelled', 'denied', 'timeout', 'run-end',
  'retry-scheduled', 'retry-started',
  'model-attempt-start', 'model-attempt-end',
  'http-start', 'http-end', 'physical-send',
  'oracle-verdict',
])

function sanitizeKindFields(kind, f) {
  const out = {}
  switch (kind) {
    case 'tool-start':
      assign(out, 'toolCallId', safeId(f.toolCallId))
      assign(out, 'toolName', safeToken(f.toolName))
      assign(out, 'requestId', safeId(f.requestId))
      assign(out, 'turn', nonNegInt(f.turn))
      assign(out, 'step', nonNegInt(f.step))
      assign(out, 'basis', safeEnum(f.basis, ['hook', 'direct', 'driver', 'session-event'], undefined))
      break
    case 'tool-end':
      assign(out, 'toolCallId', safeId(f.toolCallId))
      if (typeof f.isError === 'boolean') out.isError = f.isError
      assign(out, 'requestId', safeId(f.requestId))
      assign(out, 'turn', nonNegInt(f.turn))
      assign(out, 'step', nonNegInt(f.step))
      assign(out, 'basis', safeEnum(f.basis, ['hook', 'direct', 'driver', 'session-event'], undefined))
      break
    case 'program-start':
      assign(out, 'programId', safeId(f.programId))
      assign(out, 'toolName', safeToken(f.toolName))
      assign(out, 'parentToolCallId', safeId(f.parentToolCallId))
      break
    case 'program-end':
      assign(out, 'programId', safeId(f.programId))
      if (typeof f.ok === 'boolean') out.ok = f.ok
      break
    case 'action':
    case 'action-start':
    case 'action-end':
      assign(out, 'actionId', safeId(f.actionId))
      out.actionType = typeof f.actionType === 'string' && /^[A-Za-z][A-Za-z0-9-]{0,31}$/.test(f.actionType) ? f.actionType : 'other'
      if (kind === 'action') assign(out, 'durationMs', nonNegNum(f.durationMs))
      if (typeof f.ok === 'boolean') out.ok = f.ok
      assign(out, 'toolCallId', safeId(f.toolCallId))
      break
    case 'binding-start':
      assign(out, 'bindingId', safeId(f.bindingId))
      break
    case 'binding-end':
      assign(out, 'bindingId', safeId(f.bindingId))
      if (typeof f.ok === 'boolean') out.ok = f.ok
      break
    case 'handoff':
      assign(out, 'toolCallId', safeId(f.toolCallId))
      assign(out, 'reasonCode', safeCode(f.reasonCode))
      break
    case 'notification':
      out.basis = safeEnum(f.basis, ['driver-received', 'target-observed', 'independent-oracle'], 'driver-received')
      break
    case 'cleanup-start':
      assign(out, 'stage', safeToken(f.stage))
      assign(out, 'cleanupId', safeId(f.cleanupId))
      break
    case 'cleanup-end':
      assign(out, 'stage', safeToken(f.stage))
      assign(out, 'cleanupId', safeId(f.cleanupId))
      if (typeof f.ok === 'boolean') out.ok = f.ok
      break
    case 'process-release-start':
    case 'process-released':
    case 'process-exit':
      assign(out, 'processRef', safeId(f.processRef))
      if (kind === 'process-released' && typeof f.ok === 'boolean') out.ok = f.ok
      break
    case 'final-answer':
      assign(out, 'requestId', safeId(f.requestId))
      break
    case 'cancelled':
      assign(out, 'reasonCode', safeCode(f.reasonCode))
      break
    case 'run-end':
      out.outcome = safeEnum(f.outcome, ['verified', 'failed', 'cancelled', 'timeout', 'unknown'], 'unknown')
      break
    case 'retry-scheduled':
      assign(out, 'retryId', safeId(f.retryId))
      assign(out, 'turn', nonNegInt(f.turn))
      assign(out, 'step', nonNegInt(f.step))
      assign(out, 'retry', nonNegInt(f.retry))
      assign(out, 'maxRetries', nonNegInt(f.maxRetries))
      break
    case 'retry-started':
      assign(out, 'retryId', safeId(f.retryId))
      assign(out, 'turn', nonNegInt(f.turn))
      assign(out, 'step', nonNegInt(f.step))
      break
    case 'model-attempt-start':
      assign(out, 'requestId', safeId(f.requestId))
      out.role = safeEnum(f.role, ['main', 'aux', 'stub', 'unknown'], 'unknown')
      assign(out, 'roleBasis', safeToken(f.roleBasis))
      assign(out, 'sessionId', safeId(f.sessionId))
      break
    case 'model-attempt-end':
      assign(out, 'requestId', safeId(f.requestId))
      out.outcome = safeEnum(f.outcome, ['completed', 'failed', 'cancelled', 'abandoned', 'incomplete', 'unknown'], 'unknown')
      assign(out, 'chunkCount', nonNegInt(f.chunkCount))
      assign(out, 'finishReasonKind', safeToken(f.finishReasonKind))
      assign(out, 'timeToFirstChunkMs', nonNegNum(f.timeToFirstChunkMs))
      if (typeof f.logicalComplete === 'boolean') out.logicalComplete = f.logicalComplete
      if (typeof f.role === 'string') out.role = safeEnum(f.role, ['main', 'aux', 'stub', 'unknown'], undefined)
      break
    case 'http-start':
      assign(out, 'transportId', safeId(f.transportId))
      assign(out, 'requestId', safeId(f.requestId))
      if (f.role !== undefined) out.role = safeEnum(f.role, ['main', 'aux', 'stub', 'unknown'], 'unknown')
      break
    case 'http-end':
      assign(out, 'transportId', safeId(f.transportId))
      assign(out, 'requestId', safeId(f.requestId))
      out.outcome = safeEnum(f.outcome, ['eof', 'http-error-eof', 'send-failed', 'stream-error', 'cancelled'], 'stream-error')
      out.responseComplete = f.responseComplete === true
      if (Number.isSafeInteger(f.httpStatus) && f.httpStatus >= 100 && f.httpStatus <= 599) out.httpStatus = f.httpStatus
      assign(out, 'responseBytes', nonNegInt(f.responseBytes))
      break
    case 'physical-send':
      assign(out, 'transportId', safeId(f.transportId))
      assign(out, 'requestId', safeId(f.requestId))
      if (f.role !== undefined) out.role = safeEnum(f.role, ['main', 'aux', 'stub', 'unknown'], 'unknown')
      break
    case 'oracle-verdict':
      out.verified = f.verified === true
      break
    default:
      break
  }
  return out
}

const META_KEY_ALLOWLIST = new Set([
  'pairKey', 'side', 'taskKind', 'scenario', 'repeat', 'round', 'warmup',
  'sampleCase', 'synthetic', 'caseId', 'orderIndex', 'batchLabel', 'roleLabel',
])

function sanitizeMeta(meta) {
  const out = {}
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return out
  for (const k of Object.keys(meta).sort()) {
    if (!META_KEY_ALLOWLIST.has(k)) continue
    const v = meta[k]
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = v
    else if (typeof v === 'boolean') out[k] = v
    else if (typeof v === 'string' && v) out[k] = SAFE_ID.test(v) ? v : 'sha256:' + hash16(v)
  }
  return out
}

export function createMeter(options = {}) {
  const modelContext = new AsyncLocalStorage()
  for (const k of ['batchId', 'version', 'taskId']) {
    if (typeof options[k] !== 'string' || !options[k].trim()) throw new Error('missing or invalid ' + k)
  }
  const batchId = safeId(options.batchId)
  const version = safeId(options.version)
  const taskId = safeId(options.taskId)
  const rawClock = options.clock || (() => performance.now())
  let lastNow = -Infinity
  const now = () => {
    const v = Number(rawClock())
    if (!Number.isFinite(v)) throw new Error('clock returned non-finite value')
    if (v < lastNow) return lastNow
    lastNow = v
    return v
  }
  const clockId = typeof options.clockId === 'string' && options.clockId
    ? options.clockId
    : options.clock
      ? 'custom-clock-' + (++customClockCounter) + '-' + hash16(Math.random())
      : 'performance.now@pid-' + process.pid

  const executionClass = safeEnum(options.executionClass, ['real-model', 'zero-model', 'fixture', 'offline-stub'], 'real-model')
  const modelBoundary = safeEnum(options.modelBoundary, ['metered', 'observed-zero'], 'metered')
  const meta = sanitizeMeta(options.meta)
  const events = []
  let seq = 0
  let modelTapAttached = false
  let transportTapAttached = options.transportTapAttached === true
  let physicalTapAttached = options.physicalTapAttached === true
  const seenSessionIds = new Set()
  let duplicatesIgnoredLocal = 0
  let transportCounter = 0

  const meter = {
    batchId, version, taskId, clockId, now,
    mark(kind, fields = {}) {
      if (!KNOWN_KINDS.has(kind)) throw new Error('unknown meter event kind: ' + kind)
      const f = fields && typeof fields === 'object' ? fields : {}
      let at
      if (f.at !== undefined) {
        at = Number(f.at)
        if (!Number.isFinite(at) || at < 0) throw new Error('invalid event at')
      } else {
        at = now()
      }
      seq += 1
      const eventId = f.eventId !== undefined ? safeId(f.eventId) : 'e' + seq
      if (kind === 'tool-start' && !safeId(f.toolCallId)) throw new Error('tool-start requires toolCallId')
      if (kind === 'tool-end' && !safeId(f.toolCallId)) throw new Error('tool-end requires toolCallId')
      if ((kind === 'program-start' || kind === 'program-end') && !safeId(f.programId)) throw new Error('program event requires programId')
      if (kind === 'model-attempt-start' || kind === 'model-attempt-end') {
        if (!safeId(f.requestId)) throw new Error(kind + ' requires requestId')
      }
      if (kind === 'http-start' || kind === 'http-end') {
        if (!safeId(f.transportId)) throw new Error(kind + ' requires transportId')
      }
      if (kind === 'oracle-verdict' && typeof f.verified !== 'boolean') throw new Error('oracle-verdict requires boolean verified')
      if (kind === 'physical-send') physicalTapAttached = true
      const clean = { eventId, seq, at, kind, ...sanitizeKindFields(kind, f) }
      events.push(clean)
      return eventId
    },
    attachLlmStream(ctx, opts = {}) {
      if (!ctx || typeof ctx.on !== 'function') throw new Error('attachLlmStream requires ctx.on')
      modelTapAttached = true
      const isLoopFn = opts.isAgentLoopRequest || options.isAgentLoopRequest
      const classifyFn = opts.classifyRequest || options.classifyRequest
      const targetSessionId = opts.sessionId
      let counter = 0

      const classify = (callOptions) => {
        if (typeof classifyFn === 'function') {
          try {
            const r = classifyFn(callOptions)
            if (typeof r === 'string' && ROLES.has(r)) return { role: r, roleBasis: 'classifier' }
          } catch {}
        }
        if (typeof isLoopFn === 'function') {
          try {
            return isLoopFn(callOptions)
              ? { role: 'main', roleBasis: 'agent-loop-marker' }
              : { role: 'unknown', roleBasis: 'non-agent-loop-unclassified' }
          } catch {}
        }
        return { role: 'unknown', roleBasis: 'no-loop-marker' }
      }

      const middleware = (callOptions, next) => {
        const o = callOptions && typeof callOptions === 'object' ? callOptions : {}
        if (targetSessionId !== undefined && o.sessionId !== undefined && o.sessionId !== targetSessionId) {
          return next()
        }
        const { role, roleBasis } = classify(o)
        const requestId = typeof opts.requestIdOf === 'function' ? safeId(opts.requestIdOf(o)) : undefined
        const rid = requestId || 'mr-' + (++counter)
        const startedAt = now()
        meter.mark('model-attempt-start', {
          requestId: rid, role, roleBasis,
          sessionId: o.sessionId !== undefined ? String(o.sessionId) : undefined,
          at: startedAt,
        })
        const store = { meter, requestId: rid, role }
        let chunkCount = 0, firstChunkAt = null, finishReasonKind = null, finished = false
        const endOnce = (outcome) => {
          if (finished) return
          finished = true
          const endAt = now()
          meter.mark('model-attempt-end', {
            requestId: rid, outcome, chunkCount,
            finishReasonKind: finishReasonKind ?? undefined,
            timeToFirstChunkMs: firstChunkAt !== null ? firstChunkAt - startedAt : undefined,
            logicalComplete: outcome === 'completed' && finishReasonKind !== 'max-tokens',
            at: endAt,
          })
        }
        const isCancelErr = (err) => Boolean(o.signal?.aborted || err?.name === 'AbortError')
        let source
        try {
          source = modelContext.run(store, () => next())
        } catch (err) {
          endOnce(isCancelErr(err) ? 'cancelled' : 'failed')
          throw err
        }
        return {
          [Symbol.asyncIterator]() {
            return (async function* () {
              let it = null, completedNormally = false
              try {
                const iterable = await source
                it = iterable && typeof iterable[Symbol.asyncIterator] === 'function'
                  ? iterable[Symbol.asyncIterator]()
                  : iterable[Symbol.iterator]()
                while (true) {
                  const item = await modelContext.run(store, () => it.next())
                  if (item.done) { completedNormally = true; break }
                  const chunk = item.value
                  chunkCount += 1
                  if (firstChunkAt === null) firstChunkAt = now()
                  if (chunk && chunk.type === 'finish') {
                    const k = chunk.reason && chunk.reason.kind
                    finishReasonKind = typeof k === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(k) ? k : 'other'
                  }
                  yield chunk
                }
                if (finishReasonKind === 'error') endOnce('failed')
                else if (finishReasonKind === 'aborted') endOnce('cancelled')
                else if (finishReasonKind !== null) endOnce(finishReasonKind === 'max-tokens' ? 'incomplete' : 'completed')
                else endOnce('incomplete')
              } catch (err) {
                endOnce(isCancelErr(err) ? 'cancelled' : 'failed')
                throw err
              } finally {
                if (!completedNormally && it && typeof it.return === 'function') {
                  try { await modelContext.run(store, () => it.return()) } catch {}
                }
                if (!finished) endOnce(isCancelErr(null) ? 'cancelled' : 'abandoned')
              }
            })()
          },
        }
      }
      return ctx.on('llm/stream', middleware, { global: true })
    },
    observeSessionEvent(session, event) {
      if (!event || typeof event !== 'object' || typeof event.type !== 'string') return false
      const sid = typeof session === 'string' ? session : session?.id
      const eventId = sid !== undefined && sid !== null && sid !== '' && Number.isSafeInteger(event.seq)
        ? 'ses:' + safeId(String(sid)) + ':' + event.seq
        : undefined
      if (eventId !== undefined) {
        if (seenSessionIds.has(eventId)) { duplicatesIgnoredLocal += 1; return true }
        seenSessionIds.add(eventId)
      }
      const d = event.data && typeof event.data === 'object' ? event.data : {}
      switch (event.type) {
        case 'tool/call':
          if (d.callId === undefined || d.callId === null) return false
          meter.mark('tool-start', {
            toolCallId: String(d.callId), toolName: d.name, turn: d.turn, step: d.step,
            basis: 'session-event', eventId,
          })
          return true
        case 'tool/result':
          if (d.message?.callId === undefined || d.message?.callId === null) return false
          meter.mark('tool-end', {
            toolCallId: String(d.message.callId), isError: d.message.isError === true,
            turn: d.turn, step: d.step, basis: 'session-event', eventId,
          })
          return true
        case 'llm/retry':
          meter.mark('retry-scheduled', {
            retryId: d.retryId !== undefined ? String(d.retryId) : undefined,
            turn: d.turn, step: d.step, retry: d.retry, maxRetries: d.maxRetries, eventId,
          })
          return true
        case 'llm/retry-started':
          meter.mark('retry-started', {
            retryId: d.retryId !== undefined ? String(d.retryId) : undefined,
            turn: d.turn, step: d.step, eventId,
          })
          return true
        case 'tool/ptc-dispatch-start':
          if (d.subCallId === undefined || d.subCallId === null) return false
          meter.mark('program-start', {
            programId: String(d.subCallId), toolName: d.toolName ?? d.name,
            parentToolCallId: d.rootCallId ?? d.parentCallId, eventId,
          })
          return true
        case 'tool/ptc-dispatch':
          if (d.subCallId === undefined || d.subCallId === null) return false
          meter.mark('program-end', { programId: String(d.subCallId), eventId })
          return true
        default:
          return false
      }
    },
    attachSession(ctx, session) {
      if (!ctx || typeof ctx.on !== 'function') throw new Error('attachSession requires ctx.on')
      const targetId = typeof session === 'string' ? session : session?.id
      return ctx.on('session/event', (s, event) => {
        if (targetId !== undefined && targetId !== null && s?.id !== targetId) return
        meter.observeSessionEvent(s, event)
      })
    },
    setOracleVerdict(verified, fields = {}) {
      if (typeof verified !== 'boolean') throw new Error('verified must be boolean')
      return meter.mark('oracle-verdict', { ...fields, verified })
    },
    physicalSend(fields = {}) {
      const ctx = modelContext.getStore()
      return meter.mark('physical-send', {
        ...fields,
        transportId: fields.transportId ?? 'phys-' + (seq + 1),
        requestId: fields.requestId ?? ctx?.requestId,
        role: fields.role ?? ctx?.role,
      })
    },
    wrapFetch(fetchImpl) {
      if (typeof fetchImpl !== 'function') throw new Error('wrapFetch requires a fetch function')
      transportTapAttached = true
      return function wrappedFetch(input, init) {
        const store = modelContext.getStore()
        const requestId = store?.requestId
        const role = ROLES.has(store?.role) ? store.role : 'unknown'
        const transportId = 'ht-' + (++transportCounter)
        const signal = init?.signal ?? (typeof Request !== 'undefined' && input instanceof Request ? input.signal : undefined)
        const isCancel = (err) => Boolean(signal?.aborted || err?.name === 'AbortError')
        meter.mark('http-start', { transportId, requestId, role })

        let httpStatus, responseBytes = 0, ended = false
        const endHttp = (outcome, responseComplete) => {
          if (ended) return
          ended = true
          meter.mark('http-end', { transportId, requestId, outcome, responseComplete, httpStatus, responseBytes })
        }

        let responsePromise
        try {
          responsePromise = Promise.resolve(modelContext.run(store, () => fetchImpl(input, init)))
        } catch (err) {
          endHttp(isCancel(err) ? 'cancelled' : 'send-failed', false)
          return Promise.reject(err)
        }
        return responsePromise.then((res) => {
          httpStatus = Number.isSafeInteger(res?.status) ? res.status : undefined
          if (!res || !res.body) {
            endHttp(httpStatus !== undefined && httpStatus >= 400 ? 'http-error-eof' : 'eof', true)
            return res
          }
          const reader = res.body.getReader()
          let streamDone = false
          const stream = new ReadableStream({
            async pull(controller) {
              if (streamDone) { controller.close(); return }
              let item
              try {
                item = await modelContext.run(store, () => reader.read())
              } catch (err) {
                streamDone = true
                endHttp(isCancel(err) ? 'cancelled' : 'stream-error', false)
                controller.error(err)
                return
              }
              if (item.done) {
                streamDone = true
                endHttp(httpStatus !== undefined && httpStatus >= 400 ? 'http-error-eof' : 'eof', true)
                controller.close()
              } else {
                if (item.value) responseBytes += item.value.byteLength || 0
                controller.enqueue(item.value)
              }
            },
            async cancel(reason) {
              streamDone = true
              endHttp('cancelled', false)
              try { await reader.cancel(reason) } catch {}
            },
          })
          return new Response(stream, { status: res.status, statusText: res.statusText, headers: res.headers })
        }, (err) => {
          endHttp(isCancel(err) ? 'cancelled' : 'send-failed', false)
          throw err
        })
      }
    },
    notePhysicalTapAttached() { physicalTapAttached = true },
    snapshot() {
      return JSON.parse(JSON.stringify({
        schemaVersion: METER_SCHEMA_VERSION,
        meterVersion: '1.0.0',
        clockId,
        clockBasis: 'monotonic-ms',
        batchId, version, taskId,
        executionClass, modelBoundary,
        modelTapAttached, transportTapAttached, physicalTapAttached,
        duplicatesIgnored: duplicatesIgnoredLocal,
        meta,
        events,
      }))
    },
    summary() {
      return replayMeter(meter.snapshot())
    },
  }

  // Internal hooks for sibling attach/wrap methods added on this module below.
  Object.defineProperties(meter, {
    _markModelTap: { value: () => { modelTapAttached = true } },
    _markTransportTap: { value: () => { transportTapAttached = true } },
    _context: { value: modelContext },
  })
  return meter
}
