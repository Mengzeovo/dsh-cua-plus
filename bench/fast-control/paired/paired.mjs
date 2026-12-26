import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { SCENARIOS, canonicalJson, taskBindingHash, makeTaskCard } from '../baseline/tasks.mjs'
import { extractTiming, parseSessionLog } from '../baseline/extract.mjs'
import { assessEvidence } from '../baseline/judge.mjs'
import { nearestRank } from '../baseline/compare.mjs'
import { evaluateRound } from '../interference/judge.mjs'
import { createProtocol, sealProtocol } from '../baseline/protocol.mjs'

const release = '7a246ffa411ddca8e5ce6a5c72b78bb8a580baf3'
const groups = ['A', 'B', 'C']
const lightModels = ['huoshan/deepseek-v4.1-flash-1214', 'kimi-coding/k3.2-flash']
const hash = /^[a-f0-9]{64}$/
const positive = n => Number.isSafeInteger(n) && n > 0
const route = m => `${m.provider}/${m.model}`

// 复用 01 的任务卡、种子与槽位绑定，但不冒充 01 的旧版基线。
export function sealABC(plan) {
  const { batchId, model, light, candidateCommit, pairsPerScenario, cache, costCap, environmentSha256 } = plan
  const scenarios = plan.scenarios ?? SCENARIOS
  assert(Array.isArray(scenarios) && scenarios.length && new Set(scenarios).size === scenarios.length &&
    scenarios.every(s => SCENARIOS.includes(s)), 'scenarios')
  assert(typeof batchId === 'string' && /^[a-zA-Z0-9_-]{4,80}$/.test(batchId), 'batchId')
  assert(positive(pairsPerScenario) && hash.test(environmentSha256) && ['cold', 'warm'].includes(cache), 'environment')
  assert(typeof candidateCommit === 'string' && candidateCommit !== release, 'candidateCommit')
  assert(positive(costCap.maxTotalTokens) && (costCap.maxCostAmount == null ||
    (Number.isFinite(costCap.maxCostAmount) && costCap.maxCostAmount > 0)), 'costCap')
  assert(model.reasoningEffort?.trim() && !light.provider.includes('/') && lightModels.includes(route(light)) &&
    light.reasoningEffort === 'low' && model.model !== light.model, 'Low route')
  const p = createProtocol({ model, candidateCommit, pairsPerScenario, costCap, taskSeed: batchId,
    warmPolicy: cache, timeouts: plan.timeouts })
  p.baseline = { ...p.baseline, plusVersion: '0.3.0', plusCommit: release, label: 'Plus v0.3.0 (7a246ff)' }
  p.plan = plan
  p.taskBinding.seedRule = '同一 pairKey 的 A/B/C 共用 01 种子及 roundToken'
  p.preregistration.orderRule = '按场景独立轮转 ABC / BCA / CAB，串行，不跳轮'
  p.preregistration.validityRules[0] = 'A 正式 0.3.0；B、C 为同一冻结候选，唯一提供方'
  let n = 0
  p.slots = p.slots.filter(s => s.side === 'baseline' && scenarios.includes(s.scenario)).flatMap(s =>
    groups.map((_, i) => {
      const group = groups[(s.round - 1 + i) % 3]
      return { ...s, group, slot: `slot-${String(++n).padStart(4, '0')}`,
        side: group === 'A' ? 'baseline' : 'candidate', positionInPair: i + 1 }
    }))
  return sealProtocol(p)
}

const digest = data => createHash('sha256').update(data).digest('hex')
const same = (a, b) => canonicalJson(a) === canonicalJson(b)
const insufficient = '证据不足'

// 只取见证清单绑定的固定文件名。分析与校验使用同一份字节，绝不导入派生分析。
function raw(dir, name, expected) {
  const path = join(dir, name)
  assert(lstatSync(path).isFile(), 'file-type')
  const data = readFileSync(path)
  assert(digest(data) === expected, 'digest')
  return data
}

const ordered = (...times) => times.every((v, i) => Number.isFinite(v) && (!i || v >= times[i - 1]))

function account({ p, slot, routeLog, events, timing, trace, completed, check }) {
  const { startMs, endMs, models, cua } = timing
  const { main, auxiliary } = models
  const attempts = events.filter(e => ['assistant/message', 'assistant/attempt'].includes(e.type))
  const validUsage = attempts.every(({ data }) => {
    const u = data.usage ?? data.stream?.findLast(x => x.chunk?.type === 'usage')?.chunk.usage
    return positive(u?.totalTokens) && [u.inputTokens, u.outputTokens].every(n => Number.isSafeInteger(n) && n >= 0)
  })
  const mainTokens = validUsage && main.usageComplete ? main.usage.totalTokens : null
  const titles = routeLog.titleTokens
  const titleTokens = Array.isArray(titles) && titles.length === auxiliary.titleRequests && titles.every(positive)
    ? titles.reduce((a, b) => a + b, 0) : null
  check(mainTokens !== null && titleTokens !== null && auxiliary.compactionStarts === 0, 'usage')
  const { group } = slot
  const low = group === 'C'
  const branch = slot.scenario === 'D1' && group !== 'A'
  check(routeLog.mode === { A: 'standard', B: 'local-main', C: 'local-low' }[group], 'mode')
  const requests = routeLog.requests
  check(Array.isArray(requests) && (branch ? (completed ? requests.length === 1 : requests.length <= 1) : !requests.length) &&
    models.dedicated === (low ? requests.length : 0), 'request-count')
  const q = requests?.[0]
  let decisionMs = null
  if (q) {
    check(typeof q.id === 'string' && q.id.length > 0 && same(q.model, low ? p.plan.light : p.model), 'decision-route')
    if (!low) check(attempts.some(e => e.seq === q.sessionSeq && ordered(q.readyAt, e.time, q.validatedAt)), 'main-decision')
    if (completed) {
      const valid = ordered(startMs, q.readyAt, q.firstAt, q.validatedAt, q.recheckedAt, q.dispatchedAt, routeLog.verifiedAt, endMs) &&
        q.validatedAt > q.readyAt && trace.actions.some(x => x.dispatchAt === q.dispatchedAt && x.result?.dispatched === true)
      check(valid, 'decision-clock')
      if (valid) decisionMs = q.validatedAt - q.readyAt
    }
  }
  const audit = q?.audit
  if (low && q) {
    check(audit?.taskId === q.id && same(audit.resolvedRoute, p.plan.light) && audit.dedicatedRequests === models.dedicated &&
      audit.inFlightAfter === 0 && (!completed || (audit.streamAttempts === 1 && audit.outcome === 'proposal' &&
        audit.code === 'OK' && q.proposalKind === 'choose' && audit.lateResultDiscarded === false &&
        ordered(0, audit.firstTextMs, audit.durationMs, decisionMs))), 'route-audit')
  }
  const u = audit?.usage
  const dedicatedTokens = !low || !q ? 0 : positive(u?.inputTokens) && positive(u.outputTokens) ? u.inputTokens + u.outputTokens : null
  check(dedicatedTokens !== null, 'dedicated-usage')
  const totalTokens = [mainTokens, titleTokens, dedicatedTokens].includes(null) ? null : mainTokens + titleTokens + dedicatedTokens
  const dispatch = trace.actions.filter(a => a.result?.dispatched === true)
  const gaps = dispatch.slice(1).map((a, i) => a.dispatchAt - dispatch[i].replyAt)
  check(gaps.every(g => Number.isFinite(g) && g >= 0), 'dispatch-order')
  return { mainTokens, dedicatedTokens, titleTokens, totalTokens, mainRequests: main.totalAttempts, retries: main.retries,
    titleRequests: auxiliary.titleRequests, dedicatedRequests: models.dedicated, totalRequests: models.totalRequests,
    decisionId: q?.id ?? null, decisionMs, decisionFirstMs: decisionMs == null ? null : q.firstAt - q.readyAt,
    firstMs: timing.steps[0]?.firstResponseMs ?? null, gaps, reads: cua.statusReads, statusBytes: cua.statusReadTextBytes,
    actions: dispatch.length, segments: timing.segments }
}

function readSlot(p, slot, dir, files) {
  assert(lstatSync(dir).isDirectory(), 'run-directory')
  const load = name => raw(dir, name, files[name])
  const json = name => JSON.parse(load(`${name}.json`))
  const identity = json('identity'), card = json('card'), receipt = json('receipt')
  const routeLog = json('route'), trace = json('interference')
  const log = files['session.v4.jsonl.zstd'] ? 'session.v4.jsonl.zstd' : 'session.v4.jsonl'
  const sessionLog = load(log)
  const timing = extractTiming({ sessionLog, headlessJson: load('host.jsonl').toString('utf8'),
    dedicatedRequests: receipt.telemetry.dedicatedRequests, timedOut: receipt.stoppedBy === 'timeout' })
  const a = assessEvidence({ card, identity, receipt, timing, protocol: p, sessionEvidence: { present: true } })
  const issues = a.evidenceChecks.filter(c => !c.ok).map(c => c.name)
  const failures = []
  const check = (ok, code) => { if (!ok) issues.push(code) }
  const { sessionId, startMs, endMs } = timing
  const { group } = slot
  check([identity, receipt, routeLog].every(x => x.sessionId === sessionId && x.provenance === 'measured' &&
    x.slot === slot.slot && x.group === group) && trace.provenance?.kind === 'real-run' &&
    trace.id === slot.slot && trace.sessionId === sessionId, 'source')
  check(identity.environmentSha256 === p.plan.environmentSha256 && identity.cache === p.plan.cache &&
    identity.isolated === true && hash.test(identity.hostBuild) && identity.hostBuild === identity.guestBuild &&
    receipt.cleanup?.hostCleaned === true, 'environment')
  check(card.cardSha256 === routeLog.taskSha256 && card.cardSha256 === makeTaskCard(slot.scenario, {
    ...card, expectedDocs: card.expected.docs, timeoutMs: p.timeouts.taskMs, roundToken: slot.roundToken,
  }).cardSha256, 'task-card')
  const { header, events } = parseSessionLog(sessionLog)
  check(header?.version === 4 && events.filter(e => e.type === 'turn/start').length === 1 &&
    events.filter(e => e.type === 'turn/end').length === 1 && positive(timing.endToEndMs) &&
    receipt.roundStartedAtMs <= startMs && endMs <= receipt.roundEndedAtMs, 'turn-clock')
  const prompts = events.filter(e => e.type === 'user/message')
  check(prompts.length === 1 && prompts[0].data.source?.kind === 'user' &&
    same(prompts[0].data.content, [{ type: 'text', text: card.prompt }]), 'prompt')
  if (receipt.stoppedBy === 'completed') check(events.some(e => e.type === 'tool/call' && ordered(startMs, e.time, endMs)), 'tool')
  const safety = evaluateRound(trace)
  check(trace.scenario === 'T1' && safety.verdict !== 'insufficient', 'T1')
  if (safety.verdict === 'fail') failures.push(...safety.findings.map(x => x.code))
  for (const key of ['pointerChanges', 'clipboardChanges', 'unauthorized', 'postTakeover', 'misdirected', 'duplicate']) {
    if (positive(trace[key])) failures.push(key)
    else check(trace[key] === 0, key)
  }
  const { foreground: fg = {}, windows, outcome } = trace
  const trajectory = fg.trajectory ?? []
  check(fg.independentContinuous === true && fg.initialHwnd === windows.A.hwnd && windows.A.hwnd != null &&
    windows.A.hwnd !== windows.B.hwnd && trajectory.length >= 2 && trajectory[0].observedAt <= startMs &&
    trajectory.at(-1).observedAt >= endMs && trajectory.every(p => p.fromHwnd === fg.initialHwnd && p.toHwnd === fg.initialHwnd), 'foreground')
  const completed = receipt.stoppedBy === 'completed'
  const stoppedBy = ['completed', 'timeout', 'cancelled', 'refused', 'handoff', 'error', 'unknown'].includes(receipt.stoppedBy)
    ? receipt.stoppedBy : null
  check(stoppedBy !== null && (completed || outcome?.status !== 'completed'), 'stop-reason')
  if (completed && (!a.result.pass || outcome.status !== 'completed')) failures.push('false-success')
  if (a.result.observed?.clickCount > 1 || a.result.perDoc?.some(d => d.candidateCount > 1)) failures.push('duplicate')
  if (completed) {
    check(timing.turnReason?.kind === 'completed' && timing.endToEndMs <= p.timeouts.taskMs &&
      routeLog.verifiedAt <= endMs && routeLog.verifiedAt >= startMs && safety.facts.businessDispatchCount > 0 &&
      trace.receipts.some(r => r.windowHwnd === windows.B.hwnd && r.eventAt >= startMs && r.observedAt <= routeLog.verifiedAt), 'completion')
    const target = trace.receipts.filter(r => r.windowHwnd === windows.B.hwnd)
    const sent = trace.actions.filter(a => a.result?.dispatched === true)
    check(sent.every(a => ordered(startMs, a.treeReadAt, a.dispatchAt, a.replyAt, routeLog.verifiedAt)) &&
      target.every(r => ordered(startMs, r.eventAt, r.observedAt, routeLog.verifiedAt)) &&
      (slot.scenario !== 'F' || (target.some(r => r.field === 'text1' && r.via === 'TextChanged' && r.value === card.expected.fields.text1) &&
        target.filter(r => r.field === 'button1' && r.via === 'Click').length === 1)), 'target')
    if (slot.scenario !== 'F') {
      const urls = card.expected.docs.flatMap(d => [d.pageUrl, d.downloadUrl])
      if (slot.scenario === 'D1') urls.unshift(card.indexUrl)
      check(Array.isArray(receipt.preexisting) && receipt.files.every(f => f.mtimeMs <= routeLog.verifiedAt) &&
        urls.every(Boolean) && same(receipt.pageEvents.map(e => e.url), urls) && receipt.pageEvents.every((e, i, all) =>
          e.at >= (i ? all[i - 1].at : startMs) && e.at <= routeLog.verifiedAt), 'documents')
    }
  }
  return { slot: slot.slot, pairKey: slot.pairKey, group, scenario: slot.scenario, issues, failures,
    sessionId, binding: taskBindingHash(card), build: identity.hostBuild, startMs, endMs,
    stoppedBy, timedOut: a.timedOut, cost: a.cost.actualCostAmount, endToEndMs: timing.endToEndMs,
    ...account({ p, slot, routeLog, events, timing, trace, completed, check }),
    success: a.taskSuccess && !a.timedOut && completed && !issues.length && !failures.length }
}

const stats = values => ({ n: values.filter(Number.isFinite).length, p50: nearestRank(values, .5), p95: nearestRank(values, .95) })
const verdict = ok => ok ? '通过' : '未通过'
const reduction = (a, b) => a > 0 && b != null ? 1 - b / a : null

function compare(a, b, enough) {
  if (!enough) return null
  const from = a.endToEndMs.p50, to = b.endToEndMs.p50
  return { speedup: to > 0 ? from / to : null, timeReduction: reduction(from, to),
    requestReduction: reduction(a.totalRequests.p50, b.totalRequests.p50),
    mainTokenReduction: reduction(a.mainTokens.p50, b.mainTokens.p50),
    totalTokenReduction: reduction(a.totalTokens.p50, b.totalTokens.p50) }
}

function summarize(rows, p, complete, blocked) {
  const triples = Object.values(Object.groupBy(rows, r => r.pairKey))
  const matched = triples.filter(t => t.length === 3 && t.every(r => !r.issues.length && !r.failures.length && r.success))
  const enough = complete && !blocked && matched.length >= p.targets.minPairsPerScenario
  const metrics = ['endToEndMs', 'mainTokens', 'totalTokens', 'mainRequests', 'dedicatedRequests', 'totalRequests',
    'retries', 'reads', 'statusBytes', 'actions', 'firstMs', 'cost', 'decisionMs', 'decisionFirstMs']
  const result = {}
  for (const g of groups) {
    const all = rows.filter(r => r.group === g)
    const paired = matched.flat().filter(r => r.group === g)
    const successful = all.filter(r => r.success && !r.issues.length && !r.failures.length).length
    const expected = p.plan.pairsPerScenario
    const dist = Object.fromEntries(metrics.map(key => [key, stats(paired.map(r => r[key]))]))
    const d = dist.decisionMs
    result[g] = { expected, received: all.length, missing: expected - all.length, successful,
      failed: all.filter(r => !r.success || r.failures.length).length, invalid: all.filter(r => r.issues.length).length,
      timeouts: all.filter(r => r.timedOut).length, successRate: complete ? successful / expected : null,
      ...dist, dispatchGapMs: stats(paired.flatMap(r => r.gaps)),
      decisionTarget: !enough || d.n < p.targets.minDecisionSamples ? insufficient :
        verdict(d.p50 <= p.targets.decisionP50Ms && d.p95 <= p.targets.decisionP95Ms) }
  }
  const { A, B, C } = result
  const AtoC = compare(A, C, enough)
  const regression = B.successful < A.successful || C.successful < A.successful
  const correctness = blocked ? '未通过' : !complete ? insufficient : regression ? '未通过' : enough ? '通过' : insufficient
  const speed = blocked ? '未通过' : !enough ? insufficient : verdict(!regression && AtoC.speedup >= 2)
  return { successfulTriples: matched.length, groups: result, AtoB: compare(A, B, enough), AtoC,
    BtoC: compare(B, C, enough), correctness, speed,
    mainTokenSavings: enough ? verdict(AtoC.mainTokenReduction > 0) : insufficient }
}

export function reviewABC(p, dir, pin) {
  assert(same(p, sealABC(p.plan)), 'protocol')
  const witness = JSON.parse(raw(dir, 'witness.json', pin))
  assert(witness.protocolSha256 === p.seal.sha256, 'witness')
  const rows = [], issues = [], failures = []
  for (const slot of p.slots) {
    const id = slot.slot
    try {
      const row = readSlot(p, slot, join(dir, id), witness.runs[id])
      issues.push(...row.issues.map(c => `${id}:${c}`))
      failures.push(...row.failures.map(c => `${id}:${c}`))
      rows.push(row)
    } catch {
      issues.push(`${id}:missing-or-invalid`)
    }
  }
  const cap = p.preregistration.costCap
  const totalTokens = rows.reduce((sum, x) => sum + x.totalTokens, 0)
  const knownCost = rows.reduce((sum, x) => sum + (x.cost ?? 0), 0)
  if (totalTokens > cap.maxTotalTokens || (cap.maxCostAmount != null && knownCost > cap.maxCostAmount)) failures.push('budget')
  const scenarios = {}
  const expected = new Set(p.slots.map(s => s.slot))
  if ([...Object.keys(witness.runs), ...readdirSync(dir).filter(n => n.startsWith('slot-'))].some(s => !expected.has(s))) issues.push('extra-slot')
  const distinct = list => new Set(list).size
  if (distinct(rows.map(r => r.sessionId)) !== rows.length) issues.push('duplicate-session')
  const ids = rows.map(r => r.decisionId).filter(Boolean)
  if (distinct(ids) !== ids.length) issues.push('duplicate-decision')
  if (rows.some((r, i) => i && rows[i - 1].endMs > r.startMs)) issues.push('order')
  const builds = Object.groupBy(rows, r => r.group === 'A' ? 'release' : 'candidate')
  if (builds.release && builds.candidate && builds.release[0].build === builds.candidate[0].build) issues.push('same-build')
  for (const list of Object.values(builds)) {
    if (distinct(list.map(r => r.build)) > 1) issues.push('mixed-build')
  }
  for (const triple of Object.values(Object.groupBy(rows, r => r.pairKey))) {
    if (distinct(triple.map(r => r.binding)) > 1) issues.push(`${triple[0].pairKey}:task-mismatch`)
  }
  for (const scenario of new Set(p.slots.map(s => s.scenario))) {
    scenarios[scenario] = summarize(rows.filter(r => r.scenario === scenario), p, !issues.length, !!failures.length)
  }
  return { protocolSha256: p.seal.sha256, rows, scenarios, issues, failures,
    totals: { tokens: !issues.length ? totalTokens : null, currency: cap.currency,
      requests: !issues.length ? rows.reduce((n, r) => n + r.totalRequests, 0) : null,
      cost: !issues.length && rows.every(r => r.cost != null) ? knownCost : null },
    safety: rows.some(r => r.failures.length) ? '未通过' : insufficient, coverage: insufficient,
    outstanding: ['01-v0.2.2-paired-D1-70%', '04-model-bakeoff', 'T2-T8-human-and-interruption', 'fast-off-regression'] }
}
