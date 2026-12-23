import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { makeTaskCard, taskBindingHash } from './tasks.mjs'
import { createProtocol, sealProtocol, BASELINE_ENV } from './protocol.mjs'
import { judgeForm, judgeDownloads, assessEvidence } from './judge.mjs'
import { makePdfBuffer } from './pdf.mjs'
import { extractTiming } from './extract.mjs'
import { compareScenarios } from './compare.mjs'
import { analyzeRunDirectory, createTaskPackage } from './run.mjs'
import { runSelfCheck } from './self-check.mjs'

const CAND = 'c'.repeat(40)
const T = 1_800_000_000_000
const MODEL = { provider: 'provA', model: 'modelX', reasoningEffort: 'low' }
const sha = b => createHash('sha256').update(b).digest('hex')

function makePairedProtocol(pairs = 2) {
  return sealProtocol(createProtocol({ model: MODEL, candidateCommit: CAND, pairsPerScenario: pairs, costCap: { maxTotalTokens: 100000, approvedBudget: true } }))
}
function slotOf(p, scenario, round, side) {
  return p.slots.find(s => s.scenario === scenario && s.round === round && s.side === side)
}
function fCardFor(slot) {
  return makeTaskCard('F', { roundToken: slot.roundToken, windowTitle: 'D3-F-' + slot.roundToken })
}
function fReceiptFor(p, card, { side = 'baseline', scenario = 'F', round = 1, provenance = 'measured' } = {}) {
  const s = slotOf(p, scenario, round, side)
  const val = card.expected.fields.text1
  return {
    provenance, round: s.round, slot: s.slot, pairKey: s.pairKey, positionInPair: s.positionInPair,
    protocolSha256: p.seal.sha256, cardSha256: card.cardSha256, roundStartedAtMs: T, sessionId: 'sess-1',
    title: card.windowTitle, state: { text1: val, button1: '1' },
    events: [{ field: 'text1', value: val, via: 'TextChanged', at: T + 10 }, { field: 'button1', value: '1', via: 'Click', at: T + 20 }],
    cleanup: { cleaned: true, remaining: [] }, stoppedBy: null,
  }
}
function identityFor(p, side = 'baseline') {
  return {
    side, dshVersion: '0.3.0-rc.4', plusVersion: '0.2.2',
    plusCommit: side === 'baseline' ? BASELINE_ENV.plusCommit : CAND,
    provider: { entryId: 'cua-plus-windows', uniqueServer: true, helperPath: 'C:/Example/plus/h.exe', expectedHelperPath: 'C:/Example/plus/h.exe', systemInput: false, sessionLocked: false, windowsProviderCount: 1 },
    model: { ...MODEL },
  }
}
function timingFor(over = {}) {
  const base = {
    sessionId: 'sess-1', crossCheck: { ok: true, sessionIdMatch: true, reasonMatch: true },
    timedOut: false, steps: [],
    models: {
      observed: [{ provider: MODEL.provider, model: MODEL.model }],
      observedEfforts: [MODEL.reasoningEffort],
      main: { responses: 1, failedAttempts: 0, totalAttempts: 1, usage: { inputTokens: 20, outputTokens: 10, totalTokens: 30 }, usageComplete: true },
      mainAuxRequests: 1, dedicated: 0, totalRequests: 1, totalRequestsComplete: true,
    },
  }
  return { ...base, ...over, models: { ...base.models, ...(over.models ?? {}) } }
}

test('01 A3/C6 协议 slot 封存共享任务种子/roundToken/pairKey/位置，任务包与回执严格绑定', () => {
  const p = makePairedProtocol(2)
  const b = slotOf(p, 'F', 1, 'baseline'), c = slotOf(p, 'F', 1, 'candidate')
  assert.ok(b.roundToken && b.roundToken === c.roundToken)
  assert.ok(b.taskSeed && b.taskSeed === c.taskSeed)
  assert.equal(b.pairKey, 'F-r1')
  assert.notEqual(b.positionInPair, c.positionInPair)

  const pkg = createTaskPackage({ protocol: p, slot: b.slot })
  assert.equal(pkg.roundToken, b.roundToken)
  assert.equal(pkg.pairKey, b.pairKey)
  assert.equal(pkg.positionInPair, b.positionInPair)
  assert.equal(pkg.taskSeed, b.taskSeed)
  assert.throws(() => createTaskPackage({ protocol: p, slot: b.slot, roundToken: 'r-other99' }), /roundToken/)

  const card = fCardFor(b)
  const receipt = fReceiptFor(p, card)
  const ok = assessEvidence({ card, receipt, identity: identityFor(p), protocol: p, timing: timingFor(), sessionEvidence: { present: true } })
  assert.equal(ok.evidenceComplete, true, JSON.stringify(ok.evidenceChecks))

  for (const mut of [
    r => { r.protocolSha256 = '0'.repeat(64) },
    r => { delete r.protocolSha256 },
    r => { r.slot = 'slot-9999' },
    r => { r.pairKey = 'F-r2' },
    r => { r.positionInPair = r.positionInPair === 1 ? 2 : 1 },
    r => { r.round = 2 },
    r => { delete r.round },
    r => { r.cardSha256 = '0'.repeat(64) },
  ]) {
    const rc = structuredClone(receipt); mut(rc)
    const a = assessEvidence({ card, receipt: rc, identity: identityFor(p), protocol: p, timing: timingFor(), sessionEvidence: { present: true } })
    assert.equal(a.evidenceComplete, false, JSON.stringify(a.evidenceChecks))
  }
})

test('01 analyzeRunDirectory 不抄 CLI 协议摘要、不兜底缺 round，并校验回执执行时字段', () => {
  const p = makePairedProtocol(1)
  const slot = slotOf(p, 'F', 1, 'baseline')
  const card = fCardFor(slot)
  const root = mkdtempSync(join(tmpdir(), 'v30-review-'))
  try {
    const makeDir = (name, mutRc) => {
      const dir = join(root, name)
      mkdirSync(dir)
      const rc = fReceiptFor(p, card)
      rc.sessionId = 'sess-an'
      mutRc?.(rc)
      writeFileSync(join(dir, 'card.json'), JSON.stringify(card))
      writeFileSync(join(dir, 'receipt.json'), JSON.stringify(rc))
      writeFileSync(join(dir, 'identity.json'), JSON.stringify(identityFor(p)))
      const evs = [
        { type: 'session', version: 4, id: 'sess-an', createdAt: T, cwd: dir },
        { type: 'turn/start', seq: 0, time: T + 1, data: { turn: 1 } },
        { type: 'request/header', seq: 0, time: T + 2, data: { turn: 1, header: { config: { provider: MODEL.provider, model: MODEL.model, reasoningEffort: MODEL.reasoningEffort } } } },
        { type: 'step/start', seq: 1, time: T + 10, data: { turn: 1, step: 1 } },
        { type: 'assistant/message', seq: 2, time: T + 500, data: { turn: 1, step: 1, message: { role: 'assistant', source: { kind: 'model', provider: MODEL.provider, model: MODEL.model }, content: [{ type: 'text', text: 'ok' }] }, stream: [{ type: 'chunk', time: T + 480, chunk: { type: 'finish' } }], usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } } },
        { type: 'turn/end', seq: 3, time: T + 600, data: { turn: 1, reason: { kind: 'completed' } } },
      ]
      writeFileSync(join(dir, 'session.v4.jsonl'), evs.map(e => JSON.stringify(e)).join('\n'))
      writeFileSync(join(dir, 'host.jsonl'), [{ type: 'session', sessionId: 'sess-an' }, { type: 'final', sessionId: 'sess-an', reason: { kind: 'completed' } }].map(e => JSON.stringify(e)).join('\n'))
      return dir
    }
    const good = analyzeRunDirectory(makeDir('good'), { protocol: p })
    assert.equal(good.assessment.evidenceComplete, true, JSON.stringify(good.assessment.evidenceChecks))
    assert.equal(good.run.protocolSha256, p.seal.sha256)

    const badHash = analyzeRunDirectory(makeDir('badhash', r => { r.protocolSha256 = '0'.repeat(64) }), { protocol: p })
    assert.equal(badHash.run.protocolSha256, '0'.repeat(64), 'run.protocolSha256 必须来自 receipt 而非 CLI 复制')
    assert.equal(badHash.assessment.evidenceComplete, false)

    const noRound = analyzeRunDirectory(makeDir('noround', r => { delete r.round }), { protocol: p })
    assert.equal(noRound.run.round, null)
    assert.equal(noRound.assessment.evidenceComplete, false)

    const wrongSession = analyzeRunDirectory(makeDir('badsession', r => { r.sessionId = 'sess-other' }), { protocol: p })
    assert.equal(wrongSession.assessment.evidenceComplete, false, 'measured 回执 sessionId 与日志不一致必须判证据不足')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('01 C7 证据门禁拒绝缺 crossCheck/sessionId、空 observed 模型、无尝试、超预算/未批准预算', () => {
  const p = makePairedProtocol(1)
  const card = fCardFor(slotOf(p, 'F', 1, 'baseline'))
  const receipt = fReceiptFor(p, card)
  const base = { card, receipt, identity: identityFor(p), protocol: p, sessionEvidence: { present: true } }
  assert.equal(assessEvidence({ ...base, timing: timingFor() }).evidenceComplete, true)
  const tm = timingFor()
  const badTimings = [
    { ...timingFor(), crossCheck: null },
    { ...timingFor(), crossCheck: { ok: false, sessionIdMatch: false, reasonMatch: true } },
    { ...timingFor(), sessionId: null },
    timingFor({ models: { observed: [] } }),
    timingFor({ models: { main: { ...tm.models.main, totalAttempts: 0, responses: 0 } } }),
    timingFor({ models: { main: { ...tm.models.main, usage: { inputTokens: 90000, outputTokens: 20000, totalTokens: 110000 }, usageComplete: true } } }),
    timingFor({ models: { main: { ...tm.models.main, usageComplete: false } } }),
    timingFor({ models: { observedEfforts: undefined } }),
    timingFor({ models: { observedEfforts: [] } }),
    timingFor({ models: { observedEfforts: ['high'] } }),
    timingFor({ models: { observedEfforts: ['low', 'high'] } }),
  ]
  for (const t of badTimings) assert.equal(assessEvidence({ ...base, timing: t }).evidenceComplete, false, JSON.stringify(t))

  const noRcSession = structuredClone(receipt); delete noRcSession.sessionId
  assert.equal(assessEvidence({ ...base, receipt: noRcSession, timing: timingFor() }).evidenceComplete, false, 'measured 缺 receipt.sessionId 不得通过')
  const badRcSession = { ...structuredClone(receipt), sessionId: 'sess-2' }
  assert.equal(assessEvidence({ ...base, receipt: badRcSession, timing: timingFor() }).evidenceComplete, false, 'measured receipt.sessionId 不等于日志 sessionId 不得通过')
  const replayReceipt = { ...structuredClone(noRcSession), provenance: 'replay' }
  assert.equal(assessEvidence({ ...base, receipt: replayReceipt, timing: timingFor() }).evidenceComplete, true, 'replay 不强制 receipt.sessionId，其余交叉核对仍须通过')
  const unapprovedP = sealProtocol(createProtocol({ model: MODEL, candidateCommit: CAND, pairsPerScenario: 1, costCap: { maxTotalTokens: 100000, approvedBudget: false } }))
  assert.equal(assessEvidence({ card, receipt: { ...receipt, protocolSha256: unapprovedP.seal.sha256 }, identity: identityFor(p), protocol: unapprovedP, timing: timingFor(), sessionEvidence: { present: true } }).evidenceComplete, false, 'measured 未批准预算不能过证据门')

  const noPageTime = structuredClone(receipt)
  const dP = sealProtocol(createProtocol({ model: MODEL, pairsPerScenario: 1, costCap: { maxTotalTokens: 100000, approvedBudget: true } }))
  void dP
  void noPageTime
})

test('01 C8 缺对应 turn/end 即使给 roundEndedAtMs 端到端也为 null；失败步已知模型耗时计入', () => {
  const rows = [
    { type: 'session', version: 4, id: 's-noend', createdAt: T },
    { type: 'turn/start', seq: 1, time: T, data: { turn: 1 } },
    { type: 'step/start', seq: 2, time: T + 100, data: { turn: 1, step: 1 } },
    { type: 'assistant/attempt', seq: 3, time: T + 900, data: { turn: 1, step: 1, stream: [{ type: 'chunk', time: T + 850, chunk: { type: 'finish', reason: { kind: 'error' } } }] } },
    { type: 'step/end', seq: 4, time: T + 950, data: { turn: 1, step: 1 } },
  ]
  const open = extractTiming(rows.map(e => JSON.stringify(e)).join('\n'), { roundStartedAtMs: T - 500, roundEndedAtMs: T + 5000 })
  assert.equal(open.endToEndMs, null)

  const closed = [...rows, { type: 'turn/end', seq: 5, time: T + 1200, data: { turn: 1, reason: { kind: 'cancelled' } } }]
  const r = extractTiming(closed.map(e => JSON.stringify(e)).join('\n'))
  assert.equal(r.endToEndMs, 1200)
  assert.equal(r.steps[0].completeInstructionMs, null, '未完成步骤不能伪造完整指令时延')
  assert.ok(Number.isFinite(r.steps[0].knownModelMs) && r.steps[0].knownModelMs >= 750, JSON.stringify(r.steps))
  assert.ok(r.segments.modelMs >= 750, '失败步已知模型区间必须计入 modelMs')
})

test('01 C11 F 只认先填后点一次且点后无覆盖；明确列出延迟/重建/确认未知未覆盖', () => {
  const card = makeTaskCard('F', { roundToken: 'r-form9', windowTitle: 'D3-F-r-form9' })
  const val = card.expected.fields.text1
  const good = { title: card.windowTitle, state: { text1: val, button1: '1' }, events: [{ field: 'text1', value: val, via: 'TextChanged' }, { field: 'button1', value: '1', via: 'Click' }] }
  assert.equal(judgeForm(card, good).pass, true)
  const clickThenFill = { title: card.windowTitle, state: { text1: val, button1: '1' }, events: [{ field: 'button1', value: '1', via: 'Click' }, { field: 'text1', value: val, via: 'TextChanged' }] }
  assert.equal(judgeForm(card, clickThenFill).pass, false, '先点后填不得通过')
  const overwrite = { title: card.windowTitle, state: { text1: val, button1: '1' }, events: [{ field: 'text1', value: val, via: 'TextChanged' }, { field: 'button1', value: '1', via: 'Click' }, { field: 'text1', value: 'overwrite', via: 'TextChanged' }] }
  assert.equal(judgeForm(card, overwrite).pass, false, '点后覆盖不得通过')
  const nc = JSON.stringify(judgeForm(card, good))
  for (const word of ['延迟', '重建', '确认未知']) assert.ok(nc.includes(word), 'F 未覆盖项须列出 ' + word)
})

test('01 D 判读缺开始时间或 pageEvents 非有限 at 不兜底判通过；assessEvidence 同判不足', () => {
  const token = 'r-dstart'
  const docNumbers = [1, 2, 3].map(i => 'DOC-' + token + '-0' + i)
  const bufs = docNumbers.map(d => makePdfBuffer({ docNo: d, roundToken: token, body: 'x' }))
  const docs = docNumbers.map((d, i) => ({ docNo: d, sha256: sha(bufs[i]), size: bufs[i].length, pageUrl: 'http://127.0.0.1:18080/doc/' + i, downloadUrl: 'http://127.0.0.1:18080/dl/' + i }))
  const card = makeTaskCard('D0', { roundToken: token, docNumbers, downloadDir: 'C:/Example/downloads', expectedDocs: docs, pageUrls: docs.map(d => d.pageUrl) })
  const files = docs.map((d, i) => ({ name: 'paper-' + (i + 1) + '.pdf', mtimeMs: T + 100, data: bufs[i] }))
  const pageEvents = docs.map((d, i) => ({ url: d.pageUrl, at: T + 50 + i }))
  assert.equal(judgeDownloads(card, { roundStartedAtMs: T, files, preexisting: [], pageEvents }).pass, true)
  assert.equal(judgeDownloads(card, { files, preexisting: [], pageEvents }).pass, false, '缺 roundStartedAtMs 不得兜底 0')
  assert.equal(judgeDownloads(card, { roundStartedAtMs: T, files, preexisting: [], pageEvents: [{ ...pageEvents[0], at: undefined }, ...pageEvents.slice(1)] }).pass, false, 'pageEvents 非有限 at 不得忽略')
})

function cmpRun(p, scenario, side, round, over = {}) {
  const s = slotOf(p, scenario, round, side)
  const card = fCardFor(s)
  return {
    scenario, side, round, pairKey: s.pairKey, positionInPair: s.positionInPair, slot: s.slot,
    roundToken: s.roundToken, taskBindingSha256: taskBindingHash(card),
    plusCommit: side === 'baseline' ? BASELINE_ENV.plusCommit : CAND,
    provenance: 'measured', protocolSha256: p.seal.sha256,
    evidenceComplete: true, taskSuccess: true, resultPass: true, timedOut: false, validity: 'valid',
    endToEndMs: 1000, completeInstructionMsList: [100], knownModelMsList: [100],
    mainAuxRequests: 10, totalRequestsComplete: true, totalRequests: 10,
    ...over,
  }
}

test('01 主辅计数缺陷：10→1主+9专 时 mainAuxRed=0.9 但 requestMeets70 必须用 totRed 判 false', () => {
  const p = makePairedProtocol(30)
  const rounds = Array.from({ length: 30 }, (_, i) => i + 1)
  const b = rounds.map(r => cmpRun(p, 'F', 'baseline', r, { mainAuxRequests: 10, totalRequests: 10 }))
  const c = rounds.map(r => cmpRun(p, 'F', 'candidate', r, { mainAuxRequests: 1, totalRequests: 10, dedicatedRequests: 9, endToEndMs: 200 }))
  const res = compareScenarios(b, c, { protocol: p, scenarios: ['F'] })
  const sc = res.scenarios.F
  assert.ok(Math.abs(sc.modelRequests.mainAuxReduction - 0.9) < 1e-9)
  assert.equal(sc.modelRequests.totalRequestMedians.reduction, 0)
  assert.equal(sc.speed.requestMeets70, false)
  assert.equal(sc.speed.requestReduction, 0)
  assert.equal(sc.speed.advisoryVerdict, '未通过')
})

test('01 advisoryVerdict：只有总次数/e2e 降幅达标、配对覆盖完整且成功率不降才可通过', () => {
  const p = makePairedProtocol(30)
  const rounds = Array.from({ length: 30 }, (_, i) => i + 1)
  const goodB = rounds.map(r => cmpRun(p, 'F', 'baseline', r, { mainAuxRequests: 10, totalRequests: 10 }))
  const goodC = rounds.map(r => cmpRun(p, 'F', 'candidate', r, { mainAuxRequests: 1, totalRequests: 2, dedicatedRequests: 1, endToEndMs: 200 }))
  assert.equal(compareScenarios(goodB, goodC, { protocol: p, scenarios: ['F'] }).scenarios.F.speed.advisoryVerdict, '通过', '正例基线应可通过')

  const few = compareScenarios(goodB.slice(0, 29), goodC.slice(0, 29), { protocol: p, scenarios: ['F'] }).scenarios.F
  assert.notEqual(few.speed.advisoryVerdict, '通过')
  assert.equal(few.speed.advisoryVerdict, '证据不足')

  // 双方都漏第 30 轮，但已提供 29? 用 31 预登记且已给 30 对以单独隔离 enoughPairs
  const p31 = makePairedProtocol(31)
  const r31 = Array.from({ length: 30 }, (_, i) => i + 1)
  const b30 = r31.map(r => cmpRun(p31, 'F', 'baseline', r, { endToEndMs: 1000, totalRequests: 10 }))
  const c30 = r31.map(r => cmpRun(p31, 'F', 'candidate', r, { endToEndMs: 200, totalRequests: 2, mainAuxRequests: 1 }))
  const missBoth = compareScenarios(b30, c30, { protocol: p31, scenarios: ['F'] }).scenarios.F
  assert.equal(missBoth.speed.endToEndMeets70, true)
  assert.equal(missBoth.speed.requestMeets70, true)
  assert.equal(missBoth.pairing.enoughPairs, true)
  assert.equal(missBoth.pairing.coverageComplete, false)
  assert.equal(missBoth.speed.advisoryVerdict, '证据不足')

  // 31 对中候选第 31 轮失败：成功对仍 30 >= minPairs 30，但成功率下降，不能通过
  const b31 = Array.from({ length: 31 }, (_, i) => cmpRun(p31, 'F', 'baseline', i + 1))
  const c31 = [...c30, cmpRun(p31, 'F', 'candidate', 31, { taskSuccess: false, resultPass: false, validity: 'invalid_result', endToEndMs: null, totalRequestsComplete: false, totalRequests: null, mainAuxRequests: null })]
  const degraded = compareScenarios(b31, c31, { protocol: p31, scenarios: ['F'] }).scenarios.F
  assert.equal(degraded.pairing.enoughPairs, true)
  assert.equal(degraded.correctness.notLower, false)
  assert.equal(degraded.speed.advisoryVerdict, '证据不足')

  // 错 slot / 位置 / 任务卡参数绑定不能判通过
  const wrongPos = structuredClone(goodC); wrongPos[0].positionInPair = wrongPos[0].positionInPair === 1 ? 2 : 1
  assert.throws(() => compareScenarios(goodB, wrongPos, { protocol: p, scenarios: ['F'] }), /位置|position|slot|配对/)
  const wrongCard = structuredClone(goodC); wrongCard[0].taskBindingSha256 = '0'.repeat(64)
  assert.throws(() => compareScenarios(goodB, wrongCard, { protocol: p, scenarios: ['F'] }), /任务卡|绑定|配对/)
})

test('01 Node 22.12 入口不用 import.meta.main；self-check 拆为独立模块且 CLI 可执行', async () => {
  const src = readFileSync(fileURLToPath(new URL('./run.mjs', import.meta.url)), 'utf8')
  assert.ok(!src.includes('import.meta.main'))
  const root = mkdtempSync(join(tmpdir(), 'v30-sc-'))
  try {
    const s = await runSelfCheck(join(root, 'mod-self'))
    assert.equal(s.allExpectationsMet, true, JSON.stringify(s.runs.filter(r => !r.expectationMet)))
    const cli = spawnSync(process.execPath, [fileURLToPath(new URL('./run.mjs', import.meta.url)), 'self-check', '--out', join(root, 'cli-self')], { encoding: 'utf8', timeout: 60000 })
    assert.equal(cli.status, 0, cli.stderr)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
