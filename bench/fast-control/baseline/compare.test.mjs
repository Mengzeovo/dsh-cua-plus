import test from 'node:test'
import assert from 'node:assert/strict'
import { nearestRank, summarizeRuns, compareScenarios } from './compare.mjs'
import { createProtocol, sealProtocol } from './protocol.mjs'

const protocol = sealProtocol(createProtocol({
  model: { provider: 'p', model: 'm', reasoningEffort: 'low' },
  costCap: { maxTotalTokens: 100000 },
  pairsPerScenario: 2,
  candidateCommit: 'b'.repeat(40),
}))
const pHash = protocol.seal.sha256

const mkRun = (over = {}) => ({
  scenario: 'D1', side: 'baseline', round: 1, provenance: 'measured', protocolSha256: pHash,
  evidenceComplete: true, taskSuccess: true, resultPass: true, timedOut: false, validity: 'valid',
  endToEndMs: 1000, completeInstructionMsList: [100, 200],
  ...over,
})

test('最近秩分位数：取 ceil(p*n)-1，不预取整、偶数样本不取中间两值平均', () => {
  assert.equal(nearestRank([30, 10, 20, 40], 0.5), 20) // ceil(0.5*4)-1 = 1 -> 20
  assert.equal(nearestRank([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.5), 5)
  assert.equal(nearestRank([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 20], 0.5), 6)
  assert.equal(nearestRank(Array.from({ length: 20 }, (_, i) => i + 1), 0.95), 19)
  assert.equal(nearestRank([], 0.5), null)
})

test('汇总：分母含失败与超时，成功率不得剔除失败，成功对时延与失败分开，F/D0/D1 分列不取平均', () => {
  const runs = [
    mkRun({ scenario: 'F', endToEndMs: 1000, completeInstructionMsList: [100] }),
    mkRun({ scenario: 'F', endToEndMs: 2000, completeInstructionMsList: [300] }),
    mkRun({ scenario: 'F', taskSuccess: false, resultPass: false, timedOut: true, validity: 'timeout', endToEndMs: null, completeInstructionMsList: [] }),
    mkRun({ scenario: 'F', taskSuccess: false, resultPass: false, validity: 'invalid_result', endToEndMs: 900, completeInstructionMsList: [200] }),
    mkRun({ scenario: 'D0', endToEndMs: 500, completeInstructionMsList: [50] }),
  ]
  const s = summarizeRuns(runs, { expectedProvenance: 'measured' })
  assert.equal(s.F.started, 4)
  assert.equal(s.F.taskSuccessCount, 2)
  assert.equal(s.F.timeouts, 1)
  assert.equal(s.F.invalidResult, 1)
  assert.equal(s.F.completionRate, 0.5)
  assert.equal(s.F.successEndToEnd.n, 2)
  assert.equal(s.F.successEndToEnd.p50, 1000) // 最近秩 [1000,2000] 取第 1 个
  assert.equal(s.F.modelRounds.p50, 200)
  assert.equal(s.D0.started, 1)
  assert.equal(s.D0.completionRate, 1)

  assert.throws(() => summarizeRuns([mkRun({ provenance: 'replay' })]), /回放|provenance/)
  // 回放样本可在明确指定 expectedProvenance=replay 下独立汇总，但绝不标成 measured
  const rep = summarizeRuns([mkRun({ provenance: 'replay' })], { expectedProvenance: 'replay' })
  assert.equal(rep.provenance, 'replay')
  assert.equal(rep.D1.started, 1)
})

test('同期对照：按协议哈希与 measured 校验，分母为 0 不可判定，≥70% 建议目标与成功率约束分列，退化单列', () => {
  // 每个场景 2 对；D1 基线 [1000,2000] 中位最近秩 1000，候选 [200,600] 中位 200 -> 降 80%
  const sideRuns = (side, f, d0, d1, rate = 1) => {
    const out = []
    for (const [sc, vals] of [['F', f], ['D0', d0], ['D1', d1]]) {
      vals.forEach((v, i) => out.push(mkRun({
        scenario: sc, side, round: i + 1, endToEndMs: v, completeInstructionMsList: [v / 10],
        taskSuccess: i / vals.length < rate, resultPass: i / vals.length < rate,
        validity: i / vals.length < rate ? 'valid' : 'invalid_result',
      })))
    }
    return out
  }
  const baseRuns = sideRuns('baseline', [1000, 1200], [800, 900], [1000, 2000])
  const candRuns = sideRuns('candidate', [200, 300], [1000, 1100], [200, 300])
  const c = compareScenarios(baseRuns, candRuns, { protocol })
  assert.equal(c.protocolSha256, pHash)
  assert.equal(c.provenance, 'measured')
  assert.equal(c.scenarios.D1.baseline.started, 2)
  assert.equal(c.scenarios.D1.bothSuccessEndToEnd.baselineMedianMs, 1000)
  assert.equal(c.scenarios.D1.bothSuccessEndToEnd.candidateMedianMs, 200)
  assert.ok(Math.abs(c.scenarios.D1.speed.endToEndReduction - 0.8) < 1e-9)
  assert.equal(c.scenarios.D1.speed.endToEndMeets70, true)
  assert.equal(c.scenarios.D1.degraded, false)

  // D0 退化 800->1000 单独标出 degraded，不被其他场景平均掩盖；modelRounds 也下降但单独给判定
  assert.equal(c.scenarios.D0.degraded, true)
  assert.equal(c.scenarios.D0.speed.endToEndMeets70, false)
  assert.equal(c.safety.status, '证据不足')
  assert.match(c.conclusionRule, /分列/)

  // 回放样本或协议哈希不符直接拒绝
  assert.throws(() => compareScenarios([mkRun({ provenance: 'replay' })], candRuns, { protocol }), /回放|provenance/)
  assert.throws(() => compareScenarios([mkRun({ protocolSha256: '0'.repeat(64) })], candRuns, { protocol }), /协议哈希/)
  assert.throws(() => compareScenarios(baseRuns, candRuns, { protocol: { ...protocol, model: { provider: 'x' } } }), /封存/)

  // 旧版中位数为 0 或缺对照时不可判定
  const zeroCompare = compareScenarios(
    sideRuns('baseline', [0], [0], [0]).filter(r => r.scenario === 'D1'),
    sideRuns('candidate', [0], [0], [200]).filter(r => r.scenario === 'D1'),
    { protocol, scenarios: ['D1'] },
  )
  assert.equal(zeroCompare.scenarios.D1.speed.endToEndReduction, null)
  assert.equal(zeroCompare.scenarios.D1.speed.endToEndMeets70, null)

  // 任务成功率降低标出 notLower=false
  const lowerSucc = compareScenarios(
    sideRuns('baseline', [], [], [1000, 1000]),
    sideRuns('candidate', [], [], [200, 200], 0.5),
    { protocol, scenarios: ['D1'] },
  )
  assert.equal(lowerSucc.scenarios.D1.correctness.notLower, false)
})