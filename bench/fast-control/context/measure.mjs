// node bench/fast-control/context/measure.mjs [--integrated]
// Compare exactly the same IDs first. Optionally also verify a new independent compact session.
import assert from 'node:assert/strict'
import { compactPayload } from '../../../fast-control/context/index.mjs'
import { captureJudgments, field, confirm, documentChoice } from './wire.mjs'

const integrated = process.argv.includes('--integrated')
const sizes = requests => ({
  payloadBytes: requests.reduce((n, r) => n + Buffer.byteLength(r.wire), 0),
  postBodyBytes: requests.reduce((n, r) => n + Buffer.byteLength(r.body), 0),
})

function replay({ wire, body }) {
  const envelope = JSON.parse(body)
  const compact = compactPayload(JSON.parse(wire))
  envelope.messages.at(-1).content = compact
  return { wire: compact, body: JSON.stringify(envelope) }
}

const samples = []
for (const [name, steps] of [['F+1', [field]], ['F+2', [field, confirm]], ['similar-documents', [documentChoice]]]) {
  const original = await captureJudgments(steps)
  const paired = original.map(replay)
  const before = sizes(original)
  const after = sizes(paired)
  const saved = { payloadBytes: before.payloadBytes - after.payloadBytes, postBodyBytes: before.postBodyBytes - after.postBodyBytes }
  assert.ok(saved.payloadBytes > 0 && saved.postBodyBytes > 0)
  const sample = { name, judgmentsPerSession: steps.length, legacy: before, compactReplaySameIds: after, saved }
  if (integrated) {
    const actual = await captureJudgments(steps, { compactContext: true })
    for (const [i, request] of actual.entries()) {
      // Only the single-use IDs may differ between independent sessions.
      const expected = JSON.parse(paired[i].wire)
      const received = JSON.parse(request.wire)
      for (const [j, candidate] of expected.candidates.entries()) candidate.candidateId = received.candidates[j].candidateId
      assert.deepEqual(received, expected, '宿主未开启精简或判断含义不一致')
    }
    sample.compactIndependentIds = sizes(actual)
  }
  samples.push(sample)
}
console.log(JSON.stringify({ offline: true, realModelRequests: 0, realModelWaitMs: null, samples }, null, 2))
