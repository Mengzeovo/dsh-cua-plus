import test from 'node:test'
import assert from 'node:assert/strict'
import { assertWire, observeStream, fixture, expectedBody } from './managed-wire.mjs'
import { pilotEndpointFor } from '../../../fast-control/model-route/subscription.mjs'

for (const route of [{ provider: 'huoshan', model: 'deepseek-v4.1-flash-1214' }, { provider: 'kimi-coding', model: 'k3.2-flash' }]) {
  const { provider } = route
  const endpoint = pilotEndpointFor(route)
  const spec = { route, system: 'system', payload: JSON.stringify({ candidates: [{ candidateId: 'a' }] }) }
  test(`${provider} pilot pins method, endpoint, low, payload, system and empty tool surface`, () => {
    const body = expectedBody(spec)
    const init = { method: 'POST', body: JSON.stringify(body) }
    assertWire(spec, endpoint, init)
    for (const url of [undefined, endpoint + '&extra=true', 'https://example.invalid/v1/messages']) assert.throws(() => assertWire(spec, url, init))
    for (const edit of [{ model: 'other' }, { messages: [] }, { tools: [] }, { reasoning_effort: 'high' }, { max_tokens: 9000 }, { stream: false }]) {
      assert.throws(() => assertWire(spec, endpoint, { ...init, body: JSON.stringify({ ...body, ...edit }) }))
    }
    assert.throws(() => assertWire(spec, endpoint, { ...init, method: 'GET' }))
  })
  test(`${provider} no successful receipt without exact model echo and terminal event`, async () => {
    const raw = await fixture(spec).text()
    for (const [text, wanted] of [[raw, true], [raw.replace(route.model, 'other'), false], [raw.slice(0, raw.lastIndexOf('data:')), false]]) {
      const check = {}
      const response = observeStream(new Response(text, { headers: { 'content-type': 'text/event-stream' } }), route, check)
      await response.text().catch(() => {})
      assert.equal(check.confirmed === true, wanted)
    }
  })
}


import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { reserveLane } from './managed-reservation.mjs'

test('a lane has only one send permission even after interruption; a prior uncertain reservation stops', t => {
  const dir = mkdtempSync(join(tmpdir(), 'local-test-lane-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const base = join(dir, 'huoshan')
  const marker = { provider: 'huoshan', at: '2026-12-26T16:15:33.332Z', limit: 3 }
  writeFileSync(base + '.reserved', JSON.stringify(marker))
  assert.throws(() => reserveLane(dir, 'huoshan'))
  const stop = { provider: 'huoshan', marker, localStop: 'FSYNC_UNAVAILABLE_BEFORE_NATIVE_FETCH', requests: 0, checks: [{ sent: 0 }], result: { requests: 0 } }
  writeFileSync(base + '.preflight.json', JSON.stringify({ ...stop, requests: 1 }))
  assert.throws(() => reserveLane(dir, 'huoshan'))
  writeFileSync(base + '.preflight.json', JSON.stringify(stop))
  reserveLane(dir, 'huoshan')
  assert.throws(() => reserveLane(dir, 'huoshan'))
  reserveLane(dir, 'kimi-coding')
  assert.throws(() => reserveLane(dir, 'kimi-coding'))
})
