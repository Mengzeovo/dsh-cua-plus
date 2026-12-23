import assert from 'node:assert/strict'
import { verifyProtocol } from './protocol.mjs'
import { SCENARIOS } from './tasks.mjs'

/** 最近秩分位数：排序后第 ceil(p*n) 个（1 起），不预取整、不对相邻两值取平均。 */
export function nearestRank(values, p) {
  const clean = values.filter(v => Number.isFinite(v)).toSorted((a, b) => a - b)
  if (!clean.length) return null
  assert.ok(p > 0 && p <= 1, '分位数 p 必须在 (0,1]')
  const idx = Math.max(0, Math.min(clean.length - 1, Math.ceil(p * clean.length) - 1))
  return clean[idx]
}

const rate = (a, b) => b > 0 ? a / b : null
const red = (base, cand) => (Number.isFinite(base) && base > 0 && Number.isFinite(cand)) ? 1 - cand / base : null

/** 单侧（或同组）运行汇总：必须先通过 summarizeRuns 校验 provenance 一致，失败/超时保留在分母。 */
export function summarizeRuns(runs, { expectedProvenance = 'measured' } = {}) {
  assert.ok(Array.isArray(runs), 'runs 必须是数组')
  for (const r of runs) {
    if (r.provenance !== expectedProvenance) {
      throw new Error(`provenance 不一致：期望 ${expectedProvenance}，收到 ${r.provenance}（回放样本不能混入实测统计）`)
    }
  }
  const out = { provenance: expectedProvenance }
  for (const sc of SCENARIOS) {
    const list = runs.filter(r => r.scenario === sc)
    const started = list.length
    const taskSuccessCount = list.filter(r => r.taskSuccess).length
    const valid = list.filter(r => r.validity === 'valid').length
    const invalidResult = list.filter(r => r.validity === 'invalid_result').length
    const timeouts = list.filter(r => r.timedOut === true || r.validity === 'timeout').length
    const cancelled = list.filter(r => r.validity === 'cancelled').length
    const evidenceInsufficient = list.filter(r => r.validity === 'evidence_insufficient').length
    const successEnd = list.filter(r => r.taskSuccess && Number.isFinite(r.endToEndMs)).map(r => r.endToEndMs)
    const roundSamples = list.flatMap(r => Array.isArray(r.completeInstructionMsList) ? r.completeInstructionMsList.filter(Number.isFinite) : [])
    out[sc] = {
      started,
      valid,
      invalidResult,
      timeouts,
      cancelled,
      evidenceInsufficient,
      taskSuccessCount,
      completionRate: rate(taskSuccessCount, started),
      successEndToEnd: {
        n: successEnd.length,
        p50: nearestRank(successEnd, 0.5),
        p95: nearestRank(successEnd, 0.95),
        note: '仅统计独立判读且证据均通过的完成轮；失败与超时留在上方分母与完成率中，不混入成功时延',
      },
      modelRounds: {
        n: roundSamples.length,
        p50: nearestRank(roundSamples, 0.5),
        p95: nearestRank(roundSamples, 0.95),
        basis: '每决策步骤从步骤开始到完整可用指令（completeInstructionMs）汇总样本；非纯模型推理单段',
      },
    }
  }
  return out
}

function checkGroup(runs, protocolSha, side) {
  for (const r of runs) {
    if (r.provenance !== 'measured') throw new Error('回放样本不能作为 measured 正式对照（provenance=' + r.provenance + '）')
    if (r.protocolSha256 !== protocolSha) throw new Error('两侧运行协议哈希不一致，或运行使用了不同封存协议')
  }
}

/** 同协议同期对照：按 F、D0、D1 分列，安全/正确/速度结论分列，不用平均值掩盖退化。 */
export function compareScenarios(baselineRuns, candidateRuns, { protocol, scenarios = SCENARIOS } = {}) {
  verifyProtocol(protocol)
  assert.ok(protocol.candidateCommit, '双侧同期对照要求协议预登记 candidateCommit')
  const pHash = protocol.seal.sha256
  checkGroup(baselineRuns, pHash, 'baseline')
  checkGroup(candidateRuns, pHash, 'candidate')

  const out = {
    protocolSha256: pHash,
    provenance: 'measured',
    safety: { status: '证据不足', note: '01 基线对照本身不提供人机并行或批内接管安全证据；安全须由 03/05/09 按矩阵单独取证' },
    scenarios: {},
    conclusionRule: '安全、正确、速度、覆盖分列判定；70% 降幅与样本量为规格建议口径，未经正式预算与样本预登记批准不构成发布通过',
  }

  for (const sc of scenarios) {
    const bRuns = baselineRuns.filter(r => r.scenario === sc)
    const cRuns = candidateRuns.filter(r => r.scenario === sc)
    const bSum = summarizeRuns(bRuns)[sc]
    const cSum = summarizeRuns(cRuns)[sc]
    const bByRound = new Map(bRuns.map(r => [r.round, r]))
    const cByRound = new Map(cRuns.map(r => [r.round, r]))
    const commonRounds = [...bByRound.keys()].filter(k => cByRound.has(k))
    const bothSuccess = commonRounds.map(k => ({ b: bByRound.get(k), c: cByRound.get(k) }))
      .filter(({ b, c }) => b.taskSuccess && c.taskSuccess && Number.isFinite(b.endToEndMs) && Number.isFinite(c.endToEndMs))
    const bPairTimes = bothSuccess.map(x => x.b.endToEndMs)
    const cPairTimes = bothSuccess.map(x => x.c.endToEndMs)
    const bPairMed = nearestRank(bPairTimes, 0.5)
    const cPairMed = nearestRank(cPairTimes, 0.5)
    const pairRed = red(bPairMed, cPairMed)

    // 模型往返中位数：同时报全部已记录步骤与仅双方成功对步骤两个口径，主判定用双方成功对口径防分母漂移
    const bModelPool = bothSuccess.flatMap(x => x.b.completeInstructionMsList ?? [])
    const cModelPool = bothSuccess.flatMap(x => x.c.completeInstructionMsList ?? [])
    const bModMed = nearestRank(bModelPool, 0.5)
    const cModMed = nearestRank(cModelPool, 0.5)
    const modRed = red(bModMed, cModMed)
    const pairCount = commonRounds.length
    const minPairReq = protocol.targets?.minPairsPerScenario ?? 30
    const enoughPairs = bothSuccess.length >= minPairReq

    out.scenarios[sc] = {
      baseline: bSum,
      candidate: cSum,
      pairing: {
        commonRounds: pairCount,
        bothSuccessPairs: bothSuccess.length,
        missingOrUnpairedBaseline: bRuns.length - pairCount,
        missingOrUnpairedCandidate: cRuns.length - pairCount,
        minPairRequired: minPairReq,
        enoughPairs,
      },
      bothSuccessEndToEnd: { n: bothSuccess.length, baselineMedianMs: bPairMed, candidateMedianMs: cPairMed },
      speed: {
        endToEndReduction: pairRed,
        endToEndMeets70: pairRed === null ? null : pairRed >= 0.70,
        modelRoundReduction: modRed,
        modelRoundMeets70: modRed === null ? null : modRed >= 0.70,
        advisoryVerdict: (!enoughPairs || pairRed === null || modRed === null)
          ? '证据不足'
          : ((pairRed >= 0.70 && modRed >= 0.70 && bSum.completionRate !== null && cSum.completionRate >= bSum.completionRate) ? '通过' : '未通过'),
        undecidableReason: pairRed === null ? '分母缺失或为 0，或缺少双方成功对，不可判定提速' : (!enoughPairs ? `双方成功对 ${bothSuccess.length} 少于建议最低对数 ${minPairReq}` : null),
      },
      correctness: {
        baselineCompletionRate: bSum.completionRate,
        candidateCompletionRate: cSum.completionRate,
        notLower: (bSum.completionRate !== null && cSum.completionRate !== null) ? cSum.completionRate >= bSum.completionRate : null,
      },
      degraded: pairRed !== null ? pairRed < 0 : (bSum.successEndToEnd.p50 !== null && cSum.successEndToEnd.p50 !== null ? cSum.successEndToEnd.p50 > bSum.successEndToEnd.p50 : null),
    }
  }
  return out
}
