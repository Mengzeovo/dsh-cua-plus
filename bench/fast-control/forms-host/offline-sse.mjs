// In-memory event framing only; each test controls its grant, choice and counters.
export function choiceStream(model, proposal) {
  const content = JSON.stringify(proposal)
  const frame = { model, choices: [{ index: 0, delta: { content }, finish_reason: 'stop' }] }
  const body = `data: ${JSON.stringify(frame)}\n\ndata: [DONE]\n\n`
  return { bytes: Buffer.byteLength(body), response: new Response(body, { headers: { 'content-type': 'text/event-stream' } }) }
}
