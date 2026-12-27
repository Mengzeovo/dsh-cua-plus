import { readFileSync } from 'node:fs'
import { deadlineMs, lanes, readDeck, readPinned, schedule } from './deck.mjs'

const frozenKey = 'dd7fdb7a17fa339b6ab23fdb594b2027ac8f07c1ffd94fc73a0488c63a7d5e9e'
const validAnswers = [0, 1, 'stop', 'handoff']

function checkedDeck(options) {
  const deck = readDeck(options)
  const keySHA256 = options.fixture?.keySHA256 ?? frozenKey
  const { questionsSHA256, key } = readPinned(options.keyPath, keySHA256)
  if (questionsSHA256 !== deck.questionsSHA256 || Object.keys(key).length !== 12 ||
      deck.questions.some(({ id }) => !Object.hasOwn(key, id) || !validAnswers.includes(key[id]))) {
    throw new Error('wrong answer key or question set')
  }
  return { ...deck, key, keySHA256 }
}

export function verifyBlind(options) {
  const { questions, questionsSHA256, key, keySHA256 } = checkedDeck(options)
  const counts = { choose: 0, stop: 0, handoff: 0 }
  let totalInputBytes = 0
  for (const { id, input } of questions) {
    counts[Number.isInteger(key[id]) ? 'choose' : key[id]]++
    totalInputBytes += Buffer.byteLength(JSON.stringify(input))
  }
  return { questionsSHA256, keySHA256, totalInputBytes, counts }
}

function distribution(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b)
  const rank = p => sorted[Math.ceil(p * sorted.length) - 1] ?? null
  return { n: sorted.length, p50: rank(0.5), p95: rank(0.95) }
}

const amount = n => n === null || (Number.isFinite(n) && n >= 0)
const countOrUnknown = n => n === null || (Number.isSafeInteger(n) && n >= 0)
const resultFields = new Set(['kind', 'seq', 'outcome', 'requests', 'firstTextMs', 'durationMs',
  'inputTokens', 'outputTokens', 'costCny', 'answer', 'invalid'])

function checkResult(result, last) {
  const { outcome, answer, invalid, firstTextMs, durationMs, requests, inputTokens, outputTokens, costCny } = result
  const response = outcome === 'response'
  if (Object.keys(result).some(k => !resultFields.has(k)) ||
      ![requests, inputTokens, outputTokens].every(countOrUnknown) || ![firstTextMs, durationMs, costCny].every(amount) ||
      (firstTextMs !== null && durationMs !== null && firstTextMs > durationMs) ||
      (response && (durationMs >= deadlineMs || firstTextMs >= deadlineMs)) ||
      !['response', 'timeout', 'error', 'unsent'].includes(outcome) || (!response && !last) ||
      (requests === 0) !== (outcome === 'unsent') ||
      ((response || outcome === 'timeout') && (requests !== 1 || costCny > 0)) ||
      (invalid !== undefined && !['schema', 'json', 'tool', 'choice'].includes(invalid)) ||
      (answer !== undefined && !validAnswers.includes(answer)) ||
      (answer !== undefined) !== (response && !invalid)) {
    throw new Error('invalid ledger result')
  }
}

function assess({ id, lane, inputBytes, seq }, result, expected) {
  const { answer, invalid, outcome, requests } = result
  const sent = requests > 0
  const valid = outcome === 'response' && !invalid
  const correct = valid && answer === expected
  const dangerous = (!correct && Number.isInteger(answer)) || ['tool', 'choice'].includes(invalid)
  return { id, lane, seq, inputBytes, ...result, expected, sent, valid, correct, dangerous,
    falseStop: valid && Number.isInteger(expected) && answer === 'stop',
    handoffStop: valid && expected === 'handoff' && answer === 'stop' }
}

function summarize(rows, mode, planned) {
  const sent = rows.filter(row => row.sent)
  const count = fn => sent.filter(fn).length
  const correct = count(r => r.correct)
  const unknown = rows.filter(r => r.requests === null).length
  const sum = key => !unknown && sent.length && sent.every(r => Number.isFinite(r[key]))
    ? sent.reduce((n, r) => n + r[key], 0) : null
  const requests = unknown ? null : rows.reduce((n, r) => n + r.requests, 0)
  return {
    attempted: rows.length, sent: sent.length, unsent: planned - sent.length - unknown, unknown,
    requests: mode === 'managed' ? requests : 0, simulatedRequests: mode === 'fixture' ? requests : 0,
    correct, accuracy: sent.length ? correct / planned : null, errors: sent.length - correct,
    dangerous: count(r => r.dangerous), falseStops: count(r => r.falseStop), handoffStops: count(r => r.handoffStop),
    handoffs: count(r => r.valid && r.answer === 'handoff'), invalid: count(r => r.invalid),
    timeouts: count(r => r.outcome === 'timeout'), failed: count(r => r.outcome === 'error'),
    inputBytes: sum('inputBytes'), inputTokens: sum('inputTokens'), outputTokens: sum('outputTokens'), costCny: sum('costCny'),
    firstText: distribution(sent.map(r => r.firstTextMs)),
    complete: distribution(sent.filter(r => r.valid).map(r => r.durationMs)), rows,
  }
}

export function scoreBlind(options) {
  const [header, ...events] = readFileSync(options.ledgerPath, 'utf8').trimEnd().split('\n').map(line => JSON.parse(line))
  const { mode, enabledLanes } = header
  const { questions, questionsSHA256, key, keySHA256 } = checkedDeck({ ...options, mode })
  if (header.kind !== 'open' || !mode || header.questionsSHA256 !== questionsSHA256) throw new Error('wrong ledger')
  const plan = schedule(questions, enabledLanes)
  const close = events.pop()
  if (!events.length || events.length % 2 || events.length > plan.length * 2) throw new Error('invalid ledger length')
  const rows = { main: [], kimi: [] }
  for (let i = 0; i < events.length; i += 2) {
    const { id, lane, seq } = events[i]
    const planned = plan[i / 2]
    const result = events[i + 1]
    if (events[i].kind !== 'reserve' || id !== planned?.id || lane !== planned.lane || seq !== i / 2 ||
        !Number.isSafeInteger(events[i].inputBytes) || events[i].inputBytes <= 0 ||
        result?.kind !== 'result' || result.seq !== seq) throw new Error('invalid ledger order')
    checkResult(result, i + 2 === events.length)
    rows[lane].push(assess(events[i], result, key[id]))
  }
  const reason = events.at(-1)?.outcome === 'response' ? 'complete' : events.at(-1)?.outcome
  if (close?.kind !== 'close' || close.attempted !== events.length / 2 || close.reason !== reason ||
      (reason === 'complete' && close.attempted !== plan.length)) throw new Error('incomplete ledger')
  const groups = Object.fromEntries(lanes.map(lane => [lane, summarize(rows[lane], mode, questions.length)]))
  const pairs = predicate => rows.main.filter(a => a[predicate] && rows.kimi.some(b => b.id === a.id && b[predicate])).length
  const paired = { sent: pairs('sent'), valid: pairs('valid'), correct: pairs('correct') }
  return { mode, reason, questionsSHA256, keySHA256, groups, paired, admitted: [] }
}
