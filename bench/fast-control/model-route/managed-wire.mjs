import { isDeepStrictEqual } from 'node:util'
import { pilotEndpointFor } from '../../../fast-control/model-route/subscription.mjs'

const check = ok => { if (!ok) throw new Error('pilot protocol mismatch') }
const text = value => ({ type: 'text', text: value })
const cached = value => ({ ...text(value), cache_control: { type: 'ephemeral' } })

// This is an assertion on the installed SDK's own request, not a second request builder.
// rc.4 maps Low + maxTokens 256 to a separate Anthropic thinking budget and a larger total ceiling.
export function expectedBody({ route: { provider, model }, system, payload }) {
  if (provider === 'huoshan') return { model, stream: true, max_tokens: 2304, thinking: { type: 'enabled', budget_tokens: 1280, display: 'summarized' },
    system: [cached(system)], messages: [{ role: 'user', content: [cached(payload)] }] }
  return { model, stream: true, store: false, stream_options: { include_usage: true }, reasoning_effort: 'low', max_completion_tokens: 256,
    messages: [{ role: 'system', content: system }, { role: 'user', content: [text(payload)] }] }
}

export function assertWire(spec, url, init) {
  const endpoint = pilotEndpointFor(spec.route)
  check(endpoint && String(url) === endpoint && init.method === 'POST' && typeof init.body === 'string')
  check(isDeepStrictEqual(JSON.parse(init.body), expectedBody(spec)))
}

// Observe the original SSE as it streams. No raw provider content or authentication material enters the audit.
export function observeStream(response, route, audit) {
  audit.status = response.status
  check(response.ok && !response.redirected && /^text\/event-stream(?:;|$)/i.test(response.headers.get('content-type')))
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let pending = '', bytes = 0, stopped = false
  const messages = route.provider === 'huoshan'
  const line = raw => {
    if (!raw.startsWith('data:')) return
    const data = raw.slice(5).trim()
    if (!data) return
    check(!audit.confirmed)
    const packet = data === '[DONE]' ? null : JSON.parse(data)
    const echo = messages ? packet?.message?.model : packet?.model
    if (echo !== undefined) {
      audit.echo = echo === route.model
      check(audit.echo)
    }
    if (messages ? packet?.delta?.stop_reason === 'end_turn' : packet?.choices?.[0]?.finish_reason === 'stop') stopped = true
    if (messages ? packet?.type === 'message_stop' : data === '[DONE]') {
      check(stopped && audit.echo)
      audit.confirmed = true
    }
  }
  const stream = response.body.pipeThrough(new TransformStream({
    transform(chunk, out) {
      bytes += chunk.byteLength
      check(bytes <= 512 * 1024)
      pending += decoder.decode(chunk, { stream: true })
      const lines = pending.split('\n')
      pending = lines.pop()
      for (const part of lines) line(part)
      out.enqueue(chunk)
    },
    flush() { line(pending + decoder.decode()); check(audit.confirmed) },
  }))
  return new Response(stream, { headers: response.headers, status: response.status })
}

// Local deterministic response, never used in a live lane.
export function fixture({ route: { provider, model }, payload }) {
  const { candidates } = JSON.parse(payload)
  const candidateId = (candidates.find(c => c.label === '核对文号') ?? candidates[0]).candidateId
  const value = JSON.stringify({ action: 'choose', candidateId })
  const message = provider === 'huoshan'
  const events = message ? [
    { type: 'message_start', message: { id: 'dry', type: 'message', role: 'assistant', model, content: [], usage: { input_tokens: 1, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: text('') },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: value } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ] : [
    { id: 'dry', model, choices: [{ index: 0, delta: { role: 'assistant', content: value }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } },
    '[DONE]',
  ]
  const frames = events.map(e => (message ? 'event: ' + e.type + '\n' : '') + 'data: ' + (typeof e === 'string' ? e : JSON.stringify(e)) + '\n\n')
  return new Response(frames.join(''), { headers: { 'content-type': 'text/event-stream' } })
}
