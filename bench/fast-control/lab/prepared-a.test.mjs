import assert from 'node:assert/strict'
import test from 'node:test'
import { baseline05 } from './guard05-contract.mjs'
import { preparedBaseline } from './prepared-a.mjs'
import { preparedSample, focusSample } from './test-support/focus-sample.mjs'

const id = 'rc4-00000000-0001'
const sample = () => preparedSample({ id })

test('prepared A requires a whole gesture followed by stable samples, not merely a foreground window', () => {
  const { request: { windows: { A }, baseline }, streams } = sample()
  for (let n = 1; n < baseline.stableSeq; n++) assert.equal(preparedBaseline(id, A, streams.A.slice(0, n)), null)
  assert.deepEqual(preparedBaseline(id, A, streams.A), baseline)
  assert.throws(() => baseline05(id, A, streams.A))
  assert.throws(() => preparedBaseline(id, A, focusSample({ id }).streams.A))
  const start = streams.A.slice(0, 2)
  assert.throws(() => preparedBaseline(id, A, start, start[0].wall + 90001))
})

test('prepared A never resets on extra input, gaps, invalid control or a foreground change', () => {
  for (const change of [
    r => r[1].via = 'KeyDown', r => r[2].msg++, r => r[4].via = 'MouseDown', r => r[5].value = '2',
    r => r[3].fromHwnd++, r => r[5].foregroundPid++, r => r[7].prepareHwnd++, r => r[2].foregroundHwnd = 0,
    r => r[10].tick += 2000, r => r[11].pid++, r => r[8].seq--, r => r[19].via = 'Deactivated',
    r => r.push({ ...r[2], seq: r.length + 1, tick: r.at(-1).tick + 1 }),
  ]) {
    const { request, streams } = sample()
    change(streams.A)
    assert.throws(() => preparedBaseline(id, request.windows.A, streams.A), String(change))
  }
})
