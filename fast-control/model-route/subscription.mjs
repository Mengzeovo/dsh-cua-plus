// 仅支持预登记 Coding 路径。专用宿主负责以一次性、无环境回退的传输能力持有认证。
const routes = [
  ['huoshan', 'deepseek-v4.1-flash-1214', 'https://ark.cn-beijing.volces.com/api/coding/v3/chat/completions'],
  ['kimi-coding', 'k3.2-flash', 'https://api.kimi.com/coding/v1/chat/completions'],
]
// Only the isolated pilot may use the current DSH Agent Plan Messages transport.
export function pilotEndpointFor(route) {
  if (!endpointFor(route)) return undefined
  return route.provider === 'huoshan' ? 'https://ark.cn-beijing.volces.com/api/plan/v1/messages?beta=true' : endpointFor(route)
}
export function endpointFor(route) {
  return routes.find(([p, m]) => p === route?.provider && m === route?.model)?.[2]
}
const deny = (code = 'SUBSCRIPTION_LOCK_FAILED') => { throw Object.assign(new Error(code), { code }) }

// One unambiguous text stream, with a model echo, successful terminal choice and explicit end.
async function* completion(response, endpoint, model, signal) {
  if (!response?.ok || response.redirected || (response.url && response.url !== endpoint) ||
      !/^text\/event-stream(?:;|$)/i.test(response.headers.get('content-type'))) deny('SUBSCRIPTION_RESPONSE_REJECTED')
  let bytes = 0
  let pending = ''
  let stopped = false, echoed = false, done = false
  const decoder = new TextDecoder('utf-8', { fatal: true })
  for await (const part of response.body) {
    signal.throwIfAborted()
    bytes += part.byteLength
    if (bytes > 256 * 1024) deny('OUTPUT_TOO_LARGE')
    pending += decoder.decode(part, { stream: true })
    const lines = pending.split('\n')
    pending = lines.pop()
    for (const raw of lines) {
      const line = raw.trim()
      if (!line || line.startsWith(':')) continue
      if (done || !line.startsWith('data:')) deny('STREAM_INCOMPLETE')
      const data = line.slice(5).trim()
      if (data === '[DONE]') { done = true; continue }
      const frame = JSON.parse(data)
      if (frame.error || !Array.isArray(frame.choices) || frame.choices.length > 1) deny('INVALID_STREAM_FRAME')
      if (frame.model !== undefined) {
        if (frame.model !== model) deny('ROUTE_MISMATCH')
        echoed = true
      }
      const choice = frame.choices[0]
      if (choice) {
        if (stopped || choice.index !== 0 || choice.delta?.tool_calls || choice.delta?.function_call) deny('INVALID_STREAM_FRAME')
        const text = choice.delta?.content
        if (text != null && typeof text !== 'string') deny('INVALID_STREAM_FRAME')
        if (text) yield { type: 'text-delta', index: 0, text }
        if (choice.finish_reason != null && choice.finish_reason !== 'stop') deny('STREAM_INCOMPLETE')
        stopped = choice.finish_reason === 'stop'
      }
      if (frame.usage) yield { type: 'usage', usage: { inputTokens: frame.usage.prompt_tokens, outputTokens: frame.usage.completion_tokens } }
    }
  }
  if (!done || !echoed || !stopped || (pending + decoder.decode()).trim()) deny('STREAM_INCOMPLETE')
  yield { type: 'finish', reason: { kind: 'stop' } }
}

/** Register on an isolated LlmRuntime only. Never borrows an existing adapter, API key or fetch. */
export function createLockedSubscription({ llm, LlmAdapter, attributionHeaders, route, transport, approvalFor }) {
  const endpoint = endpointFor(route)
  const { provider, model } = route
  const slots = new WeakMap()
  let closed = false
  const post = transport?.post
  function locked() {
    return !closed && !!endpoint && typeof post === 'function' && transport.post === post && transport.endpoint === endpoint &&
      transport.billing === 'subscription-only' && transport.credential === 'isolated-temporary' &&
      transport.fallback === false && transport.retries === 0
  }
  if (!locked() || typeof approvalFor !== 'function' || typeof attributionHeaders !== 'function') deny()
  class LockedAdapter extends LlmAdapter {
    async prepareCall(p, m, signal) {
      const slot = slots.get(signal)
      if (!slot || slot.prepared || p !== provider || m !== model || !locked()) deny()
      slot.prepared = true
      return {
        model: { provider, id: model, name: model, reasoning: { efforts: [{ id: 'low', name: 'Low' }] } },
        async *stream(options) {
          signal.throwIfAborted()
          if (slot.attempts || options.tools !== undefined || options.signal !== signal || options.provider !== provider ||
              options.model !== model || options.reasoningEffort !== 'low' || options.maxTokens !== slot.maxTokens ||
              options.system !== slot.system || JSON.stringify(options.messages) !== slot.messages || !locked() || !slot.validate()) deny()
          const body = {
            model, reasoning_effort: 'low', max_tokens: slot.maxTokens, stream: true, stream_options: { include_usage: true },
            messages: [{ role: 'system', content: slot.system }, { role: 'user', content: slot.payload }],
          }
          slot.attempts++
          const response = await post.call(transport, endpoint, { method: 'POST', redirect: 'error', signal,
            headers: { 'content-type': 'application/json', ...attributionHeaders() }, body: JSON.stringify(body) })
          yield* completion(response, endpoint, model, signal)
          slot.confirmed = true
        },
      }
    }
    stream() { deny() }
  }
  const dispose = llm.registerAdapter([provider], new LockedAdapter())
  return Object.freeze({
    approvalFor(request) {
      if (locked() && endpointFor(request.route) === endpoint) return approvalFor(request)
    },
    async prepareLockedCall(config, signal, { validate, payload, system }) {
      if (!locked() || !validate() || endpointFor(config) !== endpoint || config.reasoningEffort !== 'low') deny()
      const slot = { validate, payload, system, attempts: 0, confirmed: false, maxTokens: config.maxTokens,
        messages: JSON.stringify([{ role: 'user', content: [{ type: 'text', text: payload }] }]) }
      slots.set(signal, slot)
      try {
        const call = await llm.prepareCall(config, signal)
        if (!slot.prepared || !locked()) deny()
        return { call, requests: () => slot.attempts, confirmed: () => slot.confirmed && locked() }
      } finally { slots.delete(signal) }
    },
    close() { if (!closed) { closed = true; dispose() } },
  })
}
