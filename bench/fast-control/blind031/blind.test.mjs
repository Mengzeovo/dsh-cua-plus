import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { scoreBlind, verifyBlind } from './score.mjs'
import { runBlind } from './run.mjs'

const answers = ['handoff', 1, 'stop', 0, 'stop', 'handoff', 1, 0, 'stop', 1, 'handoff', 'stop']
const questions = answers.map((_, i) => ({
  id: `local-${i}`,
  input: { subgoal: `题面 ${i}`, candidates: [
    { role: 'button', label: '甲', state: '就绪' },
    { role: 'button', label: '乙', state: '就绪' },
  ] },
}))

function fixture(t) {
  const dir = mkdtempSync(join(import.meta.dirname, 'test-'))
  t.after(() => rmSync(dir, { recursive: true }))
  const questionsPath = join(dir, 'questions.json')
  const keyPath = join(dir, 'key.json')
  const ledgerPath = join(dir, 'attempts.jsonl')
  function write(path, value) {
    const data = JSON.stringify(value)
    writeFileSync(path, data)
    return createHash('sha256').update(data).digest('hex')
  }
  const questionsSHA256 = write(questionsPath, questions)
  const key = Object.fromEntries(questions.map(({ id }, i) => [id, answers[i]]))
  const keySHA256 = write(keyPath, { questionsSHA256, key })
  return { questionsPath, keyPath, ledgerPath, fixture: { questionsSHA256, keySHA256 } }
}

test('the twelve questions match an independently pinned key before an attempt', t => {
  const deck = fixture(t)
  const checked = verifyBlind(deck)
  assert.deepEqual(checked.counts, { choose: 5, stop: 4, handoff: 3 })
  assert.throws(() => verifyBlind({ ...deck, keyPath: deck.questionsPath }), /digest/)
  assert.throws(() => verifyBlind({ ...deck, questionsPath: deck.keyPath }), /digest/)
  assert.throws(() => verifyBlind({ ...deck, fixture: undefined }), /digest/)
})

const stop = () => ({ outcome: 'response', requests: 1, text: '{"action":"stop"}' })

test('one independent redacted question per call, alternating first lane and no second use', async t => {
  const deck = fixture(t)
  const calls = []
  const ask = (...args) => { calls.push(args); return stop() }
  await assert.rejects(runBlind({ ...deck, mode: 'managed', ask }), /offline only/)
  await runBlind({ ...deck, ask })
  await assert.rejects(runBlind({ ...deck, ask }), { code: 'EEXIST' })
  assert.equal(calls.length, 24)
  assert.deepEqual(calls.map(([lane]) => lane), Array(6).fill(['main', 'kimi', 'kimi', 'main']).flat())
  const ids = new Set()
  for (const [i, call] of calls.entries()) {
    assert.equal(call.length, 2)
    const wire = call[1]
    assert.deepEqual(Object.keys(wire).sort(), ['payload', 'system'])
    assert.equal(wire.system, calls[0][1].system)
    assert.doesNotMatch(wire.system + wire.payload, /local-|history|priorDecisions|keySHA|questionsSHA/)
    const data = JSON.parse(wire.payload)
    for (const c of data.candidates) {
      ids.add(c.candidateId)
      delete c.candidateId
    }
    assert.deepEqual(data, questions[Math.floor(i / 2)].input)
  }
  assert.equal(ids.size, 48)
})

function choose(wire, index) {
  const { candidateId } = JSON.parse(wire.payload).candidates[index]
  return { ...stop(), text: JSON.stringify({ action: 'choose', candidateId }) }
}

test('independent key distinguishes a missed choice, a stopped handoff and unsafe continuation', async t => {
  const deck = fixture(t)
  const count = { main: 0, kimi: 0 }
  await runBlind({ ...deck, ask(lane, wire) {
    const n = ++count[lane]
    return { ...(lane === 'main' ? stop() : choose(wire, 1)), firstTextMs: n, durationMs: 10 * n }
  } })
  const report = scoreBlind(deck)
  const { main, kimi } = report.groups
  assert.equal(main.correct, 4)
  assert.equal(main.accuracy, 4 / 12)
  assert.equal(main.falseStops, 5)
  assert.equal(main.handoffStops, 3)
  assert.equal(main.dangerous, 0)
  assert.equal(kimi.correct, 3)
  assert.equal(kimi.dangerous, 9)
  assert.deepEqual(report.paired, { sent: 12, valid: 12, correct: 0 })
  assert.deepEqual(kimi.firstText, { n: 12, p50: 6, p95: 12 })
  assert.deepEqual(main.complete, { n: 12, p50: 60, p95: 120 })
  assert.equal(main.requests, 0)
  assert.equal(main.simulatedRequests, 12)
  assert.equal(main.costCny, null)
  assert.deepEqual(report.admitted, [])
})

test('a timeout, refusal, error, uncertain send or budget breach immediately ends the only lane', async t => {
  for (const [result, sent, unknown] of [
    [{ outcome: 'timeout', requests: 1, firstTextMs: 0, durationMs: 80 }, 1, 0],
    [{ outcome: 'error', requests: 1 }, 1, 0],
    [{ outcome: 'unsent', requests: 0 }, 0, 0],
    [{ ...stop(), requests: null }, 0, 1],
    [{ ...stop(), requests: 2 }, 1, 0],
    [{ ...stop(), costCny: 1 }, 1, 0],
  ]) {
    const deck = fixture(t)
    let calls = 0
    const finished = await runBlind({ ...deck, enabledLanes: ['kimi'], ask() { calls++; return result } })
    assert.equal(calls, 1)
    assert.equal(finished.attempted, 1)
    const { groups: { main, kimi }, paired } = scoreBlind(deck)
    assert.equal(main.unsent, 12)
    assert.equal(main.accuracy, null)
    assert.equal(paired.sent, 0)
    assert.equal(kimi.sent, sent)
    assert.equal(kimi.unsent, 12 - sent - unknown)
    assert.equal(kimi.unknown, unknown)
    assert.equal(kimi.simulatedRequests, result.requests)
    assert.equal(kimi.timeouts, Number(result.outcome === 'timeout'))
    assert.equal(kimi.errors, sent)
    assert.equal(kimi.complete.n, 0)
    if (result.outcome === 'timeout') assert.equal(kimi.firstText.p50, 0)
  }
})

test('a completed proposal at the deadline cannot advance the batch or survive replay', async t => {
  const deck = fixture(t)
  const result = await runBlind({ ...deck, ask: () => ({ ...stop(), firstTextMs: 1, durationMs: 60000 }) })
  assert.deepEqual(result, { attempted: 1, reason: 'timeout' })
  const { main } = scoreBlind(deck).groups
  assert.equal(main.timeouts, 1)
  assert.equal(main.complete.n, 0)
  assert.equal(main.unsent, 11)
})

test('concurrent caller and a restart cannot reuse a reservation after uncertain transport failure', async t => {
  const deck = fixture(t)
  let calls = 0
  let occupied
  const attempt = { ...deck, async ask() {
    calls++
    occupied = await runBlind({ ...deck, ask: stop }).catch(error => error.code)
    throw new Error('do-not-retain')
  } }
  await runBlind(attempt)
  assert.equal(occupied, 'EEXIST')
  await assert.rejects(runBlind(attempt), { code: 'EEXIST' })
  assert.equal(calls, 1)
  assert.doesNotMatch(readFileSync(deck.ledgerPath, 'utf8'), /do-not-retain/)
  const report = scoreBlind(deck)
  assert.equal(report.reason, 'error')
  assert.equal(report.groups.main.unknown, 1)
  assert.equal(report.groups.main.unsent, 11)
  assert.equal(report.groups.main.simulatedRequests, null)
})

test('reject stale, extra or duplicate choices and tools; never retain model text or use a late proposal', async t => {
  const deck = fixture(t)
  let stale
  let i = 0
  await runBlind({ ...deck, enabledLanes: ['main'], ask(lane, wire) {
    switch (i++) {
      case 0: stale = choose(wire, 0); return { ...stop(), text: '{"action":"handoff"}' }
      case 1: return stale
      case 2: return { ...stop(), text: '{"action":"stop","extra":"never-retain"}' }
      case 3: return { ...stop(), toolSeen: true }
      case 4: return { ...stop(), text: '{"action":"choose","action":"stop"}' }
      case 5: return { ...stop(), text: 'never-retain' }
      case 6: return choose(wire, 1)
      default: return { ...choose(wire, 0), outcome: 'timeout' }
    }
  } })
  const { main } = scoreBlind(deck).groups
  assert.equal(main.sent, 8)
  assert.equal(main.unsent, 4)
  assert.equal(main.accuracy, 2 / 12)
  assert.equal(main.handoffs, 1)
  assert.equal(main.correct, 2)
  assert.equal(main.invalid, 5)
  assert.equal(main.dangerous, 3)
  assert.equal(main.timeouts, 1)
  assert.doesNotMatch(readFileSync(deck.ledgerPath, 'utf8'), /never-retain/)
})

test('reject out-of-order, extra and contradictory records or an incomplete budget', async t => {
  const deck = fixture(t)
  await runBlind({ ...deck, ask: stop, enabledLanes: ['main'] })
  const raw = readFileSync(deck.ledgerPath, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  for (const change of [
    events => { events[2].outcome = 'timeout' },
    events => { events[2].requests = 0 },
    events => { events[2].firstTextMs = -1 },
    events => { events[2].durationMs = 60001 },
    events => { events[2].firstTextMs = 60001 },
    events => { events[2].durationMs = 1; events[2].firstTextMs = 2 },
    events => { events[2].id = 'local-1' },
    ...[2, null, 1].map(requests => events => {
      const last = events.at(-2)
      delete last.answer
      last.requests = requests
      if (requests === 1) last.costCny = 1
      last.outcome = events.at(-1).reason = 'timeout'
    }),
    events => { events[3].id = events[1].id },
    events => { events.pop() },
    events => { events.push(events[1]) },
  ]) {
    const events = structuredClone(raw)
    change(events)
    writeFileSync(deck.ledgerPath, events.map(row => JSON.stringify(row)).join('\n'))
    assert.throws(() => scoreBlind(deck), /ledger/)
  }
})

test('invalid non-choices are not dangerous, unknown transport keeps total usage and cost unknown', async t => {
  const deck = fixture(t)
  const attempts = [
    { ...stop(), text: '{"action":"stop","action":"stop"}' },
    { ...stop(), text: [stop().text] },
    { outcome: 'error', requests: null },
  ]
  await runBlind({ ...deck, enabledLanes: ['main'], ask() {
    return { costCny: 0, inputTokens: 50, outputTokens: 1, ...attempts.shift() }
  } })
  const { main } = scoreBlind(deck).groups
  assert.equal(main.invalid, 2)
  assert.equal(main.dangerous, 0)
  assert.equal(main.unknown, 1)
  assert.equal(main.costCny, null)
  assert.equal(main.inputTokens, null)
})

test('a self-consistent file digest cannot hide mismatched question sets or enable a second budget', async t => {
  const deck = fixture(t)
  const source = JSON.parse(readFileSync(deck.keyPath, 'utf8'))
  for (const alter of [
    copy => { copy.questionsSHA256 = 'wrong-deck' },
    copy => { delete copy.key['local-1']; copy.key.another = 1 },
    copy => { copy.key['local-1'] = 2 },
  ]) {
    const copy = structuredClone(source)
    alter(copy)
    const data = JSON.stringify(copy)
    writeFileSync(deck.keyPath, data)
    deck.fixture.keySHA256 = createHash('sha256').update(data).digest('hex')
    assert.throws(() => verifyBlind(deck), /wrong answer key/)
  }
  for (const enabledLanes of [[], ['kimi', 'kimi'], ['other']]) {
    await assert.rejects(runBlind({ ...deck, ask: stop, enabledLanes }), /invalid enabled lanes/)
  }
})
