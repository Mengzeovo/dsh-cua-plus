import test from 'node:test'
import assert from 'node:assert/strict'
import { createMeter, METER_SCHEMA_VERSION } from './meter.mjs'
import { replayMeter } from './replay.mjs'

const SHA = 'abcdef0123456789abcdef0123456789abcdef01'

test('meter core: monotonic performance clock, snapshot identity and replay parity', () => {
  let raw = 1000
  const m = createMeter({
    batchId: 'b-meter', version: SHA, taskId: 't-meter', clockId: 'test-clock',
    clock: () => { raw += 10; return raw; },
  })
  assert.equal(m.now(), 1010)
  const m2 = createMeter({ batchId: 'b', version: SHA, taskId: 't', clock: (() => { let x = 50; return () => (x -= 1) })() })
  const a = m2.now(), b = m2.now()
  assert.ok(b >= a, 'custom clock backwards steps clamped non-decreasing')

  const m3 = createMeter({ batchId: 'b-meter', version: SHA, taskId: 't-meter', clockId: 'test-clock', meta: { pairKey: 'p:1', side: 'P', note: 'has spaces 机密' } })
  m3.mark('user-initiated', { at: 100 })
  m3.mark('tool-start', { toolCallId: 'tc1', toolName: 'cua_fast_form', at: 120 })
  m3.mark('tool-end', { toolCallId: 'tc1', at: 150 })
  m3.mark('final-answer', { at: 160 })
  m3.setOracleVerdict(true, { at: 170 })
  const s = m3.snapshot()
  assert.equal(s.schemaVersion, METER_SCHEMA_VERSION)
  assert.equal(s.clockId, 'test-clock')
  assert.equal(s.version, SHA)
  assert.deepEqual(s.meta, { pairKey: 'p:1', side: 'P' })
  assert.equal(m3.summary().verified, true)
  assert.deepEqual(m3.summary(), replayMeter(JSON.parse(JSON.stringify(s))))
  assert.equal(m3.summary().userToFinalAnswerMs, 60)

  const snapCopy = m3.snapshot()
  snapCopy.events[0].at = 99999
  snapCopy.events.push({ kind: 'bad' })
  assert.notEqual(m3.snapshot().events[0].at, 99999)
  assert.equal(m3.snapshot().events.some(e => e.kind === 'bad'), false)
})

test('meter core: sensitive fields and free text never enter snapshot', () => {
  const m = createMeter({ batchId: 'b', version: SHA, taskId: 't', clockId: 'c' })
  m.mark('user-initiated', { at: 0 })
  m.mark('tool-start', {
    toolCallId: 'call-1', toolName: 'cua_fast_form', at: 5,
    arguments: { value: 'sk-live-123456-secret' },
    headers: { authorization: 'Bearer super-token-xyz' },
    prompt: '机密正文不要记录',
  })
  m.mark('physical-send', { transportId: 'tr-1', requestId: '请记住我的密码 secret text', role: 'main', at: 6, body: 'body-secret-abc' })
  m.mark('final-answer', { at: 20, text: '回答正文 secret-answer' })
  m.mark('run-end', { at: 21, message: '错误详情 secret-error' })
  const json = JSON.stringify(m.snapshot())
  for (const banned of ['sk-live-123456-secret', 'super-token-xyz', '机密正文', 'body-secret-abc', 'secret-answer', 'secret-error', '请记住我的密码']) {
    assert.equal(json.includes(banned), false, 'leaked: ' + banned)
  }
  for (const key of ['arguments', 'headers', 'prompt', 'body', 'message', 'text']) {
    assert.equal(m.snapshot().events.some(e => Object.hasOwn(e, key)), false, 'key retained: ' + key)
  }
  const phys = m.snapshot().events.find(e => e.kind === 'physical-send')
  assert.match(phys.requestId, /^sha256:/)
  assert.equal(phys.role, 'main')
  assert.equal(m.snapshot().physicalTapAttached, true)
  assert.equal(m.snapshot().modelBoundary, 'metered')
})

test('meter core: business verified never inferred and invalid inputs rejected', () => {
  const m = createMeter({ batchId: 'b', version: SHA, taskId: 't', clockId: 'c' })
  m.mark('tool-start', { toolCallId: 't1' })
  m.mark('tool-end', { toolCallId: 't1', ok: true })
  m.mark('final-answer')
  assert.equal(m.summary().verified, null)
  assert.throws(() => m.setOracleVerdict('true'), /boolean/)
  assert.throws(() => m.mark('not-a-kind'), /unknown.*kind/i)
  assert.throws(() => m.mark('user-initiated', { at: -1 }), /at/)
  assert.throws(() => createMeter({ batchId: 'b', version: '', taskId: 't' }), /version/)
  const z = createMeter({ batchId: 'b', version: SHA, taskId: 'tz', modelBoundary: 'observed-zero' })
  assert.equal(z.summary().mainActualSends, 0)
})
