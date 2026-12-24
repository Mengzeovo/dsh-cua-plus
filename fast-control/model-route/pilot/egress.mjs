// 槽位级出站传输守卫：每个已预留槽最多放行一次到达底层 fetch 的 HTTP 请求，强制 POST + redirect:error，
// 核验 URL/method/model/low/max_tokens/无工具/纯文本消息，并透传观测响应 SSE 的 model 字段。纯模块不依赖 Cordis。
import { PILOT_LIMITS } from './plan.mjs'

const SAFE_MODEL_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/
const SAFE_CODE_RE = /^[A-Z][A-Z0-9_]{0,63}$/
const FORBIDDEN_TOOL_KEYS = ['tools', 'tool_choice', 'functions', 'function_call']

export class PilotEgressError extends Error {
  constructor(code, message = code) { super(message); this.name = 'PilotEgressError'; this.code = code }
}
const block = (code) => { throw new PilotEgressError(code) }

function emptyObs() {
  return { httpAttempts: 0, httpStatus: null, returnedModel: null, requestConfigVerified: false, networkError: false, blockedExtraFetches: 0, lastBlockCode: null }
}

export function classifyStepVerification(step, expectedModel) {
  const s = step || {}
  const ha = Number.isSafeInteger(s.httpAttempts) ? s.httpAttempts : 0
  if (ha === 0) {
    if (s.outcome === 'refused') return 'not-dispatched-refused'
    if (s.outcome === 'cancelled') return 'not-dispatched-cancelled'
    return 'not-dispatched-failed'
  }
  if (s.networkError || s.httpStatus === null || s.httpStatus === undefined) return 'network-failure'
  if (s.httpStatus < 200 || s.httpStatus >= 300) return 'http-failure'
  if (!s.requestConfigVerified) return 'unknown-model'
  if (!s.returnedModel) return 'unknown-model'
  if (s.returnedModel !== expectedModel) return 'model-mismatch'
  if (s.outcome === 'proposal') return 'confirmed-response'
  return 'model-seen-unusable'
}

function finalizeActive(a) {
  const models = [...a.modelsSeen]
  return {
    httpAttempts: a.httpAttempts,
    httpStatus: a.httpStatus,
    returnedModel: !a.nonSafeModelSeen && models.length === 1 ? models[0] : null,
    requestConfigVerified: a.requestConfigVerified,
    networkError: a.networkError,
    blockedExtraFetches: a.blockedExtraFetches,
    lastBlockCode: a.lastBlockCode && SAFE_CODE_RE.test(a.lastBlockCode) ? a.lastBlockCode : null,
  }
}

function tapResponseModel(response, active) {
  if (!response || !response.body || typeof response.body.pipeThrough !== 'function') return response
  const decoder = new TextDecoder()
  let buf = ''
  const handleLine = (raw) => {
    const line = raw.trim()
    if (!line.startsWith('data:')) return
    const data = line.slice(5).trim()
    if (!data || data === '[DONE]') return
    let obj
    try { obj = JSON.parse(data) } catch { return }
    if (!obj || typeof obj !== 'object') return
    if (obj.model !== undefined) {
      if (typeof obj.model === 'string' && SAFE_MODEL_ID_RE.test(obj.model)) {
        if (active.modelsSeen.size < 8) active.modelsSeen.add(obj.model)
      } else {
        active.nonSafeModelSeen = true
      }
    }
  }
  const ts = new TransformStream({
    transform(chunk, controller) {
      buf += decoder.decode(chunk, { stream: true })
      let i
      while ((i = buf.indexOf('\n')) >= 0) {
        handleLine(buf.slice(0, i))
        buf = buf.slice(i + 1)
      }
      if (buf.length > 262144) buf = buf.slice(-65536)
      controller.enqueue(chunk)
    },
    flush() {
      buf += decoder.decode()
      if (buf) handleLine(buf)
    },
  })
  const tapped = response.body.pipeThrough(ts)
  return new Response(tapped, { status: response.status, statusText: response.statusText, headers: response.headers })
}

export function createSlotEgressGuard({ target, fetchImpl, maxOutputTokens = PILOT_LIMITS.maxOutputTokens }) {
  const expectedChatUrl = target.baseURL + '/chat/completions'
  const baseFetch = typeof fetchImpl === 'function' ? fetchImpl : globalThis.fetch
  let active = null
  const completed = new Map()
  let totalHttpAttempts = 0

  const guardedFetch = async (input, init = {}) => {
    if (!active) throw new PilotEgressError('PILOT_SLOT_REQUEST_CAP', '无活动已预留槽位，禁止请求')
    const a = active
    if (a.fetchCalls >= 1) {
      a.blockedExtraFetches += 1
      a.lastBlockCode = 'PILOT_SLOT_REQUEST_CAP'
      throw new PilotEgressError('PILOT_SLOT_REQUEST_CAP', '该槽位请求机会已用完，拦截重试或并发请求')
    }
    a.fetchCalls = 1
    try {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : (input && typeof input.url === 'string' ? input.url : null)
      if (url !== expectedChatUrl) block('PILOT_EGRESS_URL_BLOCKED')
      const method = init?.method !== undefined ? init.method : (input && typeof input.method === 'string' ? input.method : undefined)
      if (method !== undefined && String(method).toUpperCase() !== 'POST') block('PILOT_EGRESS_METHOD_BLOCKED')
      if (typeof init?.body !== 'string' || init.body.length === 0) block('PILOT_BODY_MISSING')
      let body
      try { body = JSON.parse(init.body) } catch { block('PILOT_BODY_INVALID') }
      if (!body || typeof body !== 'object' || Array.isArray(body)) block('PILOT_BODY_INVALID')
      if (body.model !== target.model) block('PILOT_MODEL_MISMATCH_BLOCKED')
      if (body.reasoning_effort !== 'low') block('PILOT_EFFORT_BLOCKED')
      if (body.max_tokens !== maxOutputTokens) block('PILOT_TOKEN_CAP_BLOCKED')
      for (const k of FORBIDDEN_TOOL_KEYS) if (Object.hasOwn(body, k) && body[k] !== undefined) block('PILOT_TOOLS_BLOCKED')
      if (body.stream !== true) block('PILOT_STREAM_REQUIRED')
      if (body.thinking !== undefined && body.thinking?.type !== 'enabled') block('PILOT_THINKING_BLOCKED')
      if (!Array.isArray(body.messages) || body.messages.length < 1 || body.messages.length > 4) block('PILOT_MESSAGES_BLOCKED')
      for (const m of body.messages) {
        if (!m || typeof m !== 'object') block('PILOT_CONTENT_BLOCKED')
        if (typeof m.content === 'string') continue
        if (!Array.isArray(m.content) || m.content.some((b) => !b || b.type !== 'text' || typeof b.text !== 'string')) block('PILOT_CONTENT_BLOCKED')
      }
    } catch (e) {
      a.lastBlockCode = e?.code ?? 'PILOT_BODY_INVALID'
      throw e
    }
    // 所有静态字段核验通过：准备实际触网一次，并强制 POST + redirect:error。
    a.httpAttempts += 1
    a.requestConfigVerified = true
    totalHttpAttempts += 1
    const finalInit = { ...init, method: 'POST', redirect: 'error' }
    let response
    try {
      response = await baseFetch.call(globalThis, expectedChatUrl, finalInit)
    } catch (e) {
      a.networkError = true
      throw e
    }
    a.httpStatus = Number.isSafeInteger(response?.status) ? response.status : null
    try { return tapResponseModel(response, a) } catch { return response }
  }

  return {
    fetch: guardedFetch,
    beginSlot(stepId) {
      if (active) throw new PilotEgressError('PILOT_SLOT_GATE_BUSY')
      active = { stepId, fetchCalls: 0, httpAttempts: 0, httpStatus: null, networkError: false, modelsSeen: new Set(), nonSafeModelSeen: false, requestConfigVerified: false, blockedExtraFetches: 0, lastBlockCode: null }
    },
    endSlot(stepId) {
      if (active && active.stepId === stepId) {
        completed.set(stepId, finalizeActive(active))
        active = null
      }
    },
    observe(stepId) {
      const o = completed.get(stepId)
      return o ? { ...o } : emptyObs()
    },
    totalAttempts() { return totalHttpAttempts }
  }
}
