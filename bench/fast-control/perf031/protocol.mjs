import { isDeepStrictEqual } from 'node:util'

export const baseline = '9ba84d8a2dc0fe52e4547cd0c4d304797fde952c'
// perf031/v1: changing slot counts, key format or comparison identities requires a new version.
export const groups = Object.freeze(['F+0', 'F+1', 'F+2'])
const phases = { warmup: 5, measured: 30 }
export const comparisonV1 = Object.freeze({ base: 'one synthetic program using frozen public actions and BASE judgment manager',
  candidate: 'registered cua_fast_form', clock: 'root.tools.execute (ms)', bytes: 'UTF-8',
  judgment: 'kimi-coding/k3.2-flash Low substitute only',
  isolatedContextSpeedup: null, isolatedModelSpeedup: null, endToEndSpeedup: null })

export function schedule(runId, smoke = false) {
  const pairs = []
  for (const [branches, group] of groups.entries()) {
    for (const [phase, size] of Object.entries(smoke ? { warmup: 1 } : phases)) {
      for (let round = 1; round <= size; round++) {
        const key = `${runId}-${branches}-${phase[0]}-${String(round).padStart(2, '0')}`
        const order = round % 2 ? ['base', 'candidate'] : ['candidate', 'base']
        pairs.push({ key, group, phase, round, order })
      }
    }
  }
  return pairs
}

export function isStepCard(task) {
  const match = /^trial-([a-f0-9]{8}-([0-9]+)-([wm])-([0-9]{2})-b)$/.exec(task?.taskId)
  if (!match) return false
  const [, id, index, phase, round] = match
  return groups[Number(index)] !== undefined && Number(round) > 0 &&
    Number(round) <= (phase === 'w' ? phases.warmup : phases.measured) && isDeepStrictEqual(task, card(Number(index), id))
}

export function card(branches, id) {
  return {
    enabled: true, taskId: `trial-${id}`, appHandle: 'app-X', windowId: '123', timeoutMs: 2000,
    field: '编号', value: `R031-${id}`, extraFields: [
      { field: '备注', value: `N031-${id}` }, { field: '标题', value: `T031-${id}` },
    ],
    confirm: '确认', receipt: `OK-R031-${id}`,
    ...(branches && { fieldChoices: ['文号', '名称'], route: 'kimi-coding/k3.2-flash' }),
    ...(branches === 2 && { confirmChoices: ['Verify', 'Confirm'] }),
  }
}

function sum(items, field) {
  if (!items?.every(item => Number.isFinite(item[field]) && item[field] >= 0)) return null
  return items.reduce((total, item) => total + item[field], 0)
}

function score(item, raw) {
  const { args } = item
  const { result, received } = raw ?? {}
  const wanted = [{ field: args.fieldChoices ? '文号' : '编号', value: args.value }, ...args.extraFields]
  const fields = Object.fromEntries(wanted.map(w => [w.field, w.value]))
  if (args.fieldChoices) fields.名称 = ''
  const receiptOk = received?.initialReceipt === null && received.receipt === args.receipt &&
    isDeepStrictEqual(received.writes, wanted) && isDeepStrictEqual(received.fields, fields) &&
    isDeepStrictEqual(received.atConfirmation, [fields]) && isDeepStrictEqual(received.confirmations, [args.confirmChoices ? 'Confirm' : '确认'])
  let reason = null
  if (!raw) reason = 'MISSING_RESULT'
  else if (raw.isError || !result) reason = 'HOST_ERROR'
  else if (result.outcome !== 'verified') reason = result.reason ?? 'NOT_VERIFIED'
  else if (!receiptOk) reason = 'RECEIPT_MISMATCH'
  else if (result.guardDisarmed !== true || result.confirmation !== 'verified' || result.verifiedSteps !== 4) reason = 'INCOMPLETE_TASK'
  const { calls, bridge, judgments, attempted } = raw ?? {}
  const views = calls?.filter(c => c.method === 'getState')
  const writes = calls?.filter(c => c.method === 'setValue' || c.method === 'invoke').length ?? null
  const expected = args.confirmChoices ? 2 : args.fieldChoices ? 1 : 0
  if (reason === null && (raw.outerCalls !== 1 || writes !== 4 || result.writes !== writes || result.observations !== views?.length ||
    views.length < 6 + expected || calls.length !== views.length + writes || attempted?.length !== calls.length ||
    calls.filter(c => c.method === 'setValue').length !== 3 || calls.filter(c => c.method === 'invoke').length !== 1 ||
    result.modelCalls !== expected || raw.modelRequests !== expected || judgments?.length !== expected ||
    raw.modelSessions !== (expected ? 1 : 0) || bridge?.arm !== 1 || bridge.disarm !== 1 || bridge.cancel !== 0)) {
    reason = 'COUNT_MISMATCH'
  }
  const methods = calls?.map(c => c.method) ?? null
  if (reason === null) {
    const writesInOrder = methods.filter(name => name !== 'getState')
    if (!isDeepStrictEqual(writesInOrder, ['setValue', 'setValue', 'setValue', 'invoke']) ||
      methods[0] !== 'getState' || methods[1] !== 'getState' ||
      methods.some((method, i) => attempted[i]?.method !== method ||
        (method !== 'getState' && methods[i + 1] !== 'getState'))) reason = 'ORDER_MISMATCH'
  }
  const wallMs = Number.isFinite(raw?.wallMs) && raw.wallMs >= 0 ? raw.wallMs : null
  if (reason === null && wallMs === null) reason = 'MISSING_TIMER'
  return {
    ok: reason === null, reason, receiptOk, trace: methods, wallMs, outcome: result?.outcome ?? null, verifiedSteps: result?.verifiedSteps ?? null,
    mainRequests: raw ? 0 : null, auxRequests: raw?.modelRequests ?? null, modelSessions: raw?.modelSessions ?? null,
    planningRequests: null, finalRequests: null, realModelMs: null, waitMs: null,
    outerCalls: raw?.outerCalls ?? null, internalCalls: calls?.length ?? null, attemptedCalls: attempted?.length ?? null,
    observations: views?.length ?? null, writes, bridge: bridge ?? null,
    inputBytes: raw?.inputBytes ?? null, outputBytes: raw?.outputBytes ?? null, stateBytes: sum(views, 'outputBytes'),
    modelInputBytes: sum(judgments, 'inputBytes'), modelOutputBytes: sum(judgments, 'outputBytes'),
    payloadBytes: sum(judgments, 'payloadBytes'), syntheticJudgmentMs: sum(result?.decisions, 'durationMs'),
  }
}

const metrics = ['mainRequests', 'auxRequests', 'modelSessions', 'outerCalls', 'internalCalls', 'attemptedCalls',
  'observations', 'writes', 'inputBytes', 'outputBytes', 'stateBytes', 'modelInputBytes', 'modelOutputBytes',
  'payloadBytes', 'syntheticJudgmentMs', 'waitMs']

export function summarize(rows) {
  const valid = rows.filter(r => r.base.ok && r.candidate.ok)
  function counts(side) {
    const samples = rows.map(row => row[side])
    const successes = samples.filter(s => s.ok).length
    const failures = Object.fromEntries(Object.entries(Object.groupBy(samples.filter(s => !s.ok), s => s.reason))
      .map(([reason, group]) => [reason, group.length]))
    const totals = Object.fromEntries(metrics.map(metric => [metric, sum(samples, metric)]))
    return { successes, successRate: successes / rows.length, failures, totals }
  }
  function quantile(q) {
    const rank = Math.ceil(valid.length * q) - 1
    const at = side => valid.map(row => row[side].wallMs).sort((a, b) => a - b)[rank] ?? null
    const baseMs = at('base'), candidateMs = at('candidate')
    return { baseMs, candidateMs, savedMs: valid.length ? baseMs - candidateMs : null,
      speedup: baseMs > 0 && candidateMs > 0 ? baseMs / candidateMs : null }
  }
  return { attempts: rows.length, paired: valid.length, base: counts('base'), candidate: counts('candidate'),
    p50: quantile(0.5), p95: quantile(0.95) }
}

// Keep both lanes in one isolated host; creation, teardown and scoring are outside the timer.
export function runBatch({ runId, mode, candidate, compactContext = false, smoke = false }, runHost) {
  if (!/^[a-f0-9]{8}$/.test(runId) || !['ptc', 'dedicated'].includes(mode) || !/^sha256:[a-f0-9]{64}$/.test(candidate)) {
    throw new Error('Invalid benchmark identity')
  }
  const pairs = schedule(runId, smoke)
  const cases = pairs.flatMap(({ key, group, order }) => order.map(side => ({
    args: card(groups.indexOf(group), `${key}-${side[0]}`),
    scenario: 'normal', variant: side === 'base' ? 'steps' : 'candidate',
  })))
  let results = [], batchError = null
  try {
    const rows = runHost(mode, cases, { compactContext })
    if (Array.isArray(rows) && rows.length === cases.length) results = rows
    else batchError = 'INCOMPLETE_BATCH' // Positional matches are unsafe if any row is missing.
  } catch {
    batchError = 'HOST_UNAVAILABLE' // No host stderr or partial rows in the report.
  }
  let index = 0
  for (const pair of pairs) {
    for (const side of pair.order) {
      pair[side] = score(cases[index], results[index])
      index++
    }
  }
  const summary = smoke ? null : Object.fromEntries(groups.map(group => [group,
    summarize(pairs.filter(p => p.group === group && p.phase === 'measured'))]))
  const schema = smoke ? 'perf031-smoke/v1' : 'perf031/v1'
  return { schema, provenance: 'synthetic', mode, baseline, candidate, runId, compactContext, batchError, pairs, summary }
}
