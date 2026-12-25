import test from 'node:test'
import assert from 'node:assert/strict'
import { nearestRank, summarizeRuns, compareScenarios } from './compare.mjs'
import { createProtocol, sealProtocol, BASELINE_ENV } from './protocol.mjs'

const BASE_COMMIT = BASELINE_ENV.plusCommit
const CAND_COMMIT = 'b'.repeat(40)

const protocol = sealProtocol(createProtocol({
  model: { provider: 'p', model: 'm', reasoningEffort: 'low' },
  costCap: { maxTotalTokens: 100000 },
  pairsPerScenario: 2,
  candidateCommit: CAND_COMMIT,
}))
const pHash = protocol.seal.sha256

const mkRun = (over = {}) => {
  const merged = {
    scenario: 'D1', side: 'baseline', round: 1, plusCommit: BASE_COMMIT,
    provenance: 'measured', protocolSha256: pHash,
    evidenceComplete: true, taskSuccess: true, resultPass: true, timedOut: false, validity: 'valid',
    endToEndMs: 1000, completeInstructionMsList: [100, 200],
    mainAuxRequests: 20, totalRequestsComplete: true, totalRequests: 20,
    ...over,
  }
  const s = protocol.slots.find(x => x.scenario === merged.scenario && x.round === merged.round && x.side === merged.side)
  return {
    ...merged,
    slot: 'slot' in over ? over.slot : s?.slot,
    pairKey: 'pairKey' in over ? over.pairKey : (s?.pairKey ?? (merged.scenario + '-r' + merged.round)),
    positionInPair: 'positionInPair' in over ? over.positionInPair : s?.positionInPair,
    roundToken: s?.roundToken ?? ('rt-' + merged.round),
    taskBindingSha256: 'taskBindingSha256' in over ? over.taskBindingSha256 : 'a'.repeat(64),
  }
}

test('最近秩分位数：取 ceil(p*n)-1，不预取整、偶数样本不取中间两值平均', () => {
  assert.equal(nearestRank([30, 10, 20, 40], 0.5), 20)
  assert.equal(nearestRank([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.5), 5)
  assert.equal(nearestRank([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 20], 0.5), 6)
  assert.equal(nearestRank(Array.from({ length: 20 }, (_, i) => i + 1), 0.95), 19)
  assert.equal(nearestRank([], 0.5), null)
})

test('汇总：分母含失败与超时，时延(ms)与主辅请求次数(次/轮)分开报告，失败/重复轮拒绝', () => {
  const runs = [
    mkRun({ scenario: 'F', endToEndMs: 1000, completeInstructionMsList: [100], mainAuxRequests: 10 }),
    mkRun({ scenario: 'F', round: 2, endToEndMs: 2000, completeInstructionMsList: [300], mainAuxRequests: 30 }),
    mkRun({ scenario: 'F', round: 3, taskSuccess: false, resultPass: false, timedOut: true, validity: 'timeout', endToEndMs: null, completeInstructionMsList: [] }),
    mkRun({ scenario: 'F', round: 4, taskSuccess: false, resultPass: false, validity: 'invalid_result', endToEndMs: 900, completeInstructionMsList: [200] }),
    mkRun({ scenario: 'D0', round: 1, endToEndMs: 500, completeInstructionMsList: [50], mainAuxRequests: 5 }),
  ]
  const s = summarizeRuns(runs, { expectedProvenance: 'measured' })
  assert.equal(s.F.started, 4)
  assert.equal(s.F.taskSuccessCount, 2)
  assert.equal(s.F.timeouts, 1)
  assert.equal(s.F.invalidResult, 1)
  assert.equal(s.F.completionRate, 0.5)
  assert.equal(s.F.successEndToEnd.p50, 1000)
  assert.equal(s.F.modelInstructionMs.p50, 100) // 时延样本 [100,300] 最近秩 p50=100
  assert.equal(s.F.mainAuxRequests.p50, 10)     // 主辅次数样本 [10,30] 最近秩 p50=10
  assert.equal(s.F.mainAuxRequests.unit, '次/轮')

  assert.throws(() => summarizeRuns([mkRun({ provenance: 'replay' })]), /回放|provenance/)
  assert.throws(() => summarizeRuns([mkRun({ round: 1 }), mkRun({ round: 1 })]), /重复轮/)
  assert.throws(() => summarizeRuns([mkRun({ round: 0 })]), /round|轮次/)
})

test('同期对照：按配对成功轮主辅合计请求次数比较且与指令时延分开；总请求不全不可判达标', () => {
  const pairSet = ({ bE2e, cE2e, bReq, cReq, bInst, cInst, bTotal = true, cTotal = true }) => {
    const mk = (side, commit, vals, reqs, insts, complete) => vals.map((v, i) => mkRun({
      scenario: 'D1', side, plusCommit: commit, round: i + 1, endToEndMs: v,
      mainAuxRequests: reqs[i], totalRequestsComplete: complete,
      totalRequests: complete ? reqs[i] : null,
      completeInstructionMsList: insts ? insts[i] : [Math.round(v / 10)],
    }))
    return {
      b: mk('baseline', BASE_COMMIT, bE2e, bReq, bInst, bTotal),
      c: mk('candidate', CAND_COMMIT, cE2e, cReq, cInst, cTotal),
    }
  }

  // 正例：主辅次数 [40,40]->[10,10] 降 75%，时延也降；协议 pairsPerScenario=2 但 minPairs 默认 30 故 advisoryVerdict=证据不足而纯比值可判
  const good = pairSet({ bE2e: [1000, 1200], cE2e: [200, 300], bReq: [40, 40], cReq: [10, 10] })
  const g = compareScenarios(good.b, good.c, { protocol, scenarios: ['D1'] })
  assert.equal(g.scenarios.D1.modelRequests.baselineMedianMainAux, 40)
  assert.equal(g.scenarios.D1.modelRequests.candidateMedianMainAux, 10)
  assert.equal(g.scenarios.D1.modelRequests.unit, '次/轮')
  assert.equal(g.scenarios.D1.modelRequests.mainAuxReduction, 0.75)
  assert.equal(g.scenarios.D1.modelRequests.totalRequestsComplete, true)
  assert.equal(g.scenarios.D1.speed.requestMeets70, true)
  assert.equal(g.scenarios.D1.speed.endToEndMeets70, true)
  assert.equal(g.scenarios.D1.modelInstructionMs.unit, 'ms')

  // 反例 1（lead 点名）：次数不变但端到端与指令时延都下降 ≥70%，请求次数目标不能判达标
  const sameCount = pairSet({ bE2e: [1000, 2000], cE2e: [200, 400], bReq: [30, 30], cReq: [30, 30] })
  const sc = compareScenarios(sameCount.b, sameCount.c, { protocol, scenarios: ['D1'] })
  assert.equal(sc.scenarios.D1.speed.endToEndReduction, 0.8)
  assert.equal(sc.scenarios.D1.speed.endToEndMeets70, true)
  assert.equal(sc.scenarios.D1.modelInstructionMs.reduction >= 0.7, true)
  assert.equal(sc.scenarios.D1.modelRequests.mainAuxReduction, 0)
  assert.equal(sc.scenarios.D1.speed.requestMeets70, false)
  assert.equal(sc.scenarios.D1.speed.advisoryVerdict, '未通过')

  // 反例 2（lead 点名）：未知遥测 totalRequestsComplete=false 时，即便主辅已见次数下降，也不能判总请求达标
  const unknownTele = pairSet({ bE2e: [1000, 1200], cE2e: [100, 200], bReq: [40, 40], cReq: [5, 5], bTotal: true, cTotal: false })
  const ut = compareScenarios(unknownTele.b, unknownTele.c, { protocol, scenarios: ['D1'] })
  assert.equal(ut.scenarios.D1.modelRequests.mainAuxReduction, 0.875)
  assert.equal(ut.scenarios.D1.modelRequests.totalRequestsComplete, false)
  assert.equal(ut.scenarios.D1.speed.requestMeets70, null)
  assert.equal(ut.scenarios.D1.speed.advisoryVerdict, '证据不足')

  // 反例 3：配对成功轮中有轮缺 mainAuxRequests 计数，也不能用部分轮凑数达标
  const partialCount = pairSet({ bE2e: [1000, 1200], cE2e: [100, 200], bReq: [40, 40], cReq: [5, 5] })
  partialCount.b[1].mainAuxRequests = null
  const pc = compareScenarios(partialCount.b, partialCount.c, { protocol, scenarios: ['D1'] })
  assert.equal(pc.scenarios.D1.speed.requestMeets70, null)
  assert.equal(pc.scenarios.D1.speed.advisoryVerdict, '证据不足')
})

test('对照完整性硬门禁：拒绝重复轮、混侧、混修订、无效配对、回放样本与协议哈希不符', () => {
  const mkPair = () => ({
    b: [mkRun({ scenario: 'D1', side: 'baseline', round: 1 }), mkRun({ scenario: 'D1', side: 'baseline', round: 2, endToEndMs: 1200 })],
    c: [mkRun({ scenario: 'D1', side: 'candidate', plusCommit: CAND_COMMIT, round: 1, endToEndMs: 200 }), mkRun({ scenario: 'D1', side: 'candidate', plusCommit: CAND_COMMIT, round: 2, endToEndMs: 300 })],
  })
  const ok = mkPair()
  assert.ok(compareScenarios(ok.b, ok.c, { protocol, scenarios: ['D1'] }).scenarios.D1)

  // 重复轮（同 scenario 同 round）
  let t = mkPair(); t.b.push(mkRun({ scenario: 'D1', side: 'baseline', round: 1 }))
  assert.throws(() => compareScenarios(t.b, t.c, { protocol, scenarios: ['D1'] }), /重复轮/)
  t = mkPair(); t.c.push(mkRun({ scenario: 'D1', side: 'candidate', plusCommit: CAND_COMMIT, round: 1 }))
  assert.throws(() => compareScenarios(t.b, t.c, { protocol, scenarios: ['D1'] }), /重复轮/)

  // 混侧：baseline 列表混入 side=candidate，或 candidate 列表混入 side=baseline
  t = mkPair(); t.b[0].side = 'candidate'
  assert.throws(() => compareScenarios(t.b, t.c, { protocol, scenarios: ['D1'] }), /混侧|side/)
  t = mkPair(); t.c[0].side = 'baseline'
  assert.throws(() => compareScenarios(t.b, t.c, { protocol, scenarios: ['D1'] }), /混侧|side/)

  // 混修订：任一侧 plusCommit 不等于该侧预登记修订，或两侧同修订冒充对照
  t = mkPair(); t.b[1].plusCommit = 'c'.repeat(40)
  assert.throws(() => compareScenarios(t.b, t.c, { protocol, scenarios: ['D1'] }), /修订|plusCommit/)
  t = mkPair(); t.c[0].plusCommit = BASE_COMMIT
  assert.throws(() => compareScenarios(t.b, t.c, { protocol, scenarios: ['D1'] }), /修订|plusCommit/)

  // 无效配对：两侧轮次集合不一致（缺第 2 轮或多第 3 轮）、非整数轮、pairKey 矛盾
  t = mkPair(); t.c = t.c.slice(0, 1)
  assert.throws(() => compareScenarios(t.b, t.c, { protocol, scenarios: ['D1'] }), /无效配对|配对/)
  t = mkPair(); t.c.push(mkRun({ scenario: 'D1', side: 'candidate', plusCommit: CAND_COMMIT, round: 3, endToEndMs: 100 }))
  assert.throws(() => compareScenarios(t.b, t.c, { protocol, scenarios: ['D1'] }), /无效配对|配对/)
  t = mkPair(); t.b[0].round = 1.5
  assert.throws(() => compareScenarios(t.b, t.c, { protocol, scenarios: ['D1'] }), /round|轮次/)
  t = mkPair(); t.b[0].pairKey = 'D0-r9'
  assert.throws(() => compareScenarios(t.b, t.c, { protocol, scenarios: ['D1'] }), /配对/)

  // 回放样本、协议哈希不符、封存被改仍拒绝
  t = mkPair(); t.b[0].provenance = 'replay'
  assert.throws(() => compareScenarios(t.b, t.c, { protocol, scenarios: ['D1'] }), /回放|provenance/)
  t = mkPair(); t.b[0].protocolSha256 = '0'.repeat(64)
  assert.throws(() => compareScenarios(t.b, t.c, { protocol, scenarios: ['D1'] }), /协议哈希/)
  assert.throws(() => compareScenarios(mkPair().b, mkPair().c, { protocol: { ...protocol, model: { provider: 'x' } } }), /封存/)
})
