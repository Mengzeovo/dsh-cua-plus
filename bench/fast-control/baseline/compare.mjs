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

function checkRounds(runs, { checkSide = null, checkCommit = null, protocolSha = null, protocol = null } = {}) {
  const seenRounds = new Set()
  const seenSlots = new Set()
  for (const r of runs) {
    if (checkSide !== null && r.provenance !== 'measured') throw new Error('回放样本不能作为 measured 正式对照（provenance=' + r.provenance + '）')
    if (!Number.isSafeInteger(r.round) || r.round < 1) throw new Error('非法轮次 round：必须是正整数，收到 ' + r.round)
    if (r.pairKey !== undefined && r.pairKey !== null && r.pairKey !== r.scenario + '-r' + r.round) {
      throw new Error('无效配对：pairKey 与场景/轮次不一致 ' + r.pairKey)
    }
    const rk = r.scenario + ':' + r.round
    if (seenRounds.has(rk)) throw new Error('重复轮：' + rk + ' 在同一侧出现两次')
    seenRounds.add(rk)
    if (r.slot !== undefined && r.slot !== null) {
      if (seenSlots.has(r.slot)) throw new Error('重复轮/slot：slot ' + r.slot + ' 重复出现')
      seenSlots.add(r.slot)
    }
    if (checkSide !== null) {
      if (r.side !== checkSide) throw new Error('混侧运行记录：期望 side=' + checkSide + '，收到 ' + r.side)
      if (r.plusCommit !== checkCommit) throw new Error('Plus 修订与预登记不符：期望 ' + checkCommit + '，收到 ' + r.plusCommit)
      if (r.protocolSha256 !== protocolSha) throw new Error('两侧运行协议哈希不一致，或运行使用了不同封存协议')
      if (typeof r.slot !== 'string' || !r.slot) throw new Error('无效配对：运行记录缺预登记 slot')
      if (typeof r.pairKey !== 'string' || !r.pairKey) throw new Error('无效配对：运行记录缺 pairKey')
      if (!Number.isSafeInteger(r.positionInPair) || r.positionInPair < 1) throw new Error('无效配对：运行记录缺 positionInPair 位置')
      if (protocol) {
        const s = protocol.slots.find(x => x.slot === r.slot)
        if (!s) throw new Error('无效配对：slot 不属于封存预登记 ' + r.slot)
        if (s.scenario !== r.scenario || s.round !== r.round || s.side !== r.side || s.pairKey !== r.pairKey || s.positionInPair !== r.positionInPair) {
          throw new Error('无效配对：运行 slot/轮次/pairKey/位置与封存预登记不符 ' + r.slot)
        }
      }
    }
  }
}

/** 单侧汇总：失败与超时留在分母；时延（ms）与主辅请求次数（次/轮）分开统计。 */
export function summarizeRuns(runs, { expectedProvenance = 'measured' } = {}) {
  assert.ok(Array.isArray(runs), 'runs 必须是数组')
  for (const r of runs) {
    if (r.provenance !== expectedProvenance) {
      throw new Error(`provenance 不一致：期望 ${expectedProvenance}，收到 ${r.provenance}（回放样本不能混入实测统计）`)
    }
  }
  checkRounds(runs)
  const out = { provenance: expectedProvenance }
  for (const sc of SCENARIOS) {
    const list = runs.filter(r => r.scenario === sc)
    const okRuns = list.filter(r => r.taskSuccess)
    const started = list.length
    const taskSuccessCount = okRuns.length
    const valid = list.filter(r => r.validity === 'valid').length
    const invalidResult = list.filter(r => r.validity === 'invalid_result').length
    const timeouts = list.filter(r => r.timedOut === true || r.validity === 'timeout').length
    const cancelled = list.filter(r => r.validity === 'cancelled').length
    const evidenceInsufficient = list.filter(r => r.validity === 'evidence_insufficient').length
    const successEnd = okRuns.filter(r => Number.isFinite(r.endToEndMs)).map(r => r.endToEndMs)
    const instSamples = okRuns.flatMap(r => Array.isArray(r.completeInstructionMsList) ? r.completeInstructionMsList.filter(Number.isFinite) : [])
    const knownModelSamples = list.flatMap(r => Array.isArray(r.knownModelMsList ?? r.completeInstructionMsList) ? (r.knownModelMsList ?? r.completeInstructionMsList).filter(Number.isFinite) : [])
    const reqSamples = okRuns.map(r => r.mainAuxRequests).filter(v => Number.isFinite(v))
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
        unit: 'ms', n: successEnd.length,
        p50: nearestRank(successEnd, 0.5), p95: nearestRank(successEnd, 0.95),
        note: '仅统计独立判读且证据均通过的完成轮；失败与超时留在上方分母与完成率中',
      },
      modelInstructionMs: {
        unit: 'ms', n: instSamples.length,
        p50: nearestRank(instSamples, 0.5), p95: nearestRank(instSamples, 0.95),
        basis: '成功轮内每步 completeInstructionMs（步骤开始到完整可用指令时延，单位毫秒，不是请求次数）',
      },
      knownModelMsAllRuns: {
        unit: 'ms', n: knownModelSamples.length,
        p50: nearestRank(knownModelSamples, 0.5), p95: nearestRank(knownModelSamples, 0.95),
        basis: '全部已启动轮（含失败步）的已知模型耗时 knownModelMs，缺已知值记缺不补齐',
      },
      mainAuxRequests: {
        unit: '次/轮', n: reqSamples.length,
        p50: nearestRank(reqSamples, 0.5),
        basis: '成功轮每轮主辅合计请求次数（主模型 responses+failedAttempts 含失败尝试，llm/retry 不重复加，加已知辅助请求）',
        totalRequestsCompleteAll: list.every(r => r.totalRequestsComplete === true),
      },
    }
  }
  return out
}

const roundInstructionSum = r => (Array.isArray(r.completeInstructionMsList) && r.completeInstructionMsList.length && r.completeInstructionMsList.every(Number.isFinite))
  ? r.completeInstructionMsList.reduce((a, b) => a + b, 0) : null

/** 同协议同期对照：先验证不重复轮、不混侧、不混修订、两侧轮次严格 1:1 配对，再比较时延与次数。 */
export function compareScenarios(baselineRuns, candidateRuns, { protocol, scenarios = null } = {}) {
  verifyProtocol(protocol)
  assert.ok(protocol.candidateCommit, '双侧同期对照要求协议预登记 candidateCommit')
  const pHash = protocol.seal.sha256
  checkRounds(baselineRuns, { checkSide: 'baseline', checkCommit: protocol.baseline.plusCommit, protocolSha: pHash, protocol })
  checkRounds(candidateRuns, { checkSide: 'candidate', checkCommit: protocol.candidateCommit, protocolSha: pHash, protocol })

  const out = {
    protocolSha256: pHash,
    provenance: 'measured',
    safety: { status: '证据不足', note: '01 基线对照本身不提供人机并行或批内接管安全证据；安全须由 03/05/09 按矩阵单独取证' },
    scenarios: {},
    conclusionRule: '安全、正确、速度、覆盖分列判定；70% 降幅与样本量为规格建议口径，总请求遥测不全时请求次数目标一律不可判达标',
  }

  const targetScenarios = scenarios ?? SCENARIOS.filter(s => [...baselineRuns, ...candidateRuns].some(r => r.scenario === s))
  for (const sc of targetScenarios) {
    const bRuns = baselineRuns.filter(r => r.scenario === sc)
    const cRuns = candidateRuns.filter(r => r.scenario === sc)
    if (!bRuns.length || !cRuns.length) throw new Error(`无效配对：场景 ${sc} 至少一侧无运行记录`)
    const bByRound = new Map(bRuns.map(r => [r.round, r]))
    const cByRound = new Map(cRuns.map(r => [r.round, r]))
    if (bByRound.size !== cByRound.size || [...bByRound.keys()].some(k => !cByRound.has(k))) {
      throw new Error(`无效配对：场景 ${sc} 两侧轮次集合不一致（存在缺对侧轮或多余轮）`)
    }
    const rounds = [...bByRound.keys()].sort((a, b) => a - b)
    for (const k of rounds) {
      const b = bByRound.get(k), cc = cByRound.get(k)
      if (b.pairKey !== cc.pairKey || b.slot === cc.slot) throw new Error('无效配对：同一轮两侧 pairKey 或 slot 身份矛盾')
      if (new Set([b.positionInPair, cc.positionInPair]).size !== 2) throw new Error('无效配对：同一 pairKey 两侧 positionInPair 位置须为 1 和 2')
      if (typeof b.taskBindingSha256 !== 'string' || !b.taskBindingSha256 || b.taskBindingSha256 !== cc.taskBindingSha256 || (b.roundToken !== undefined && b.roundToken !== cc.roundToken)) {
        throw new Error('无效配对：两侧任务卡参数绑定 taskBindingSha256/roundToken 不一致')
      }
    }
    const expectedBSlots = protocol.slots.filter(s => s.scenario === sc && s.side === 'baseline')
    const expectedCSlots = protocol.slots.filter(s => s.scenario === sc && s.side === 'candidate')
    const bSlotsSeen = new Set(bRuns.map(r => r.slot))
    const cSlotsSeen = new Set(cRuns.map(r => r.slot))
    const missingBaselineSlots = expectedBSlots.map(s => s.slot).filter(x => !bSlotsSeen.has(x))
    const missingCandidateSlots = expectedCSlots.map(s => s.slot).filter(x => !cSlotsSeen.has(x))
    const coverageComplete = missingBaselineSlots.length === 0 && missingCandidateSlots.length === 0 &&
      bRuns.length === expectedBSlots.length && cRuns.length === expectedCSlots.length
    const bSum = summarizeRuns(bRuns)[sc]
    const cSum = summarizeRuns(cRuns)[sc]

    const bothSuccess = rounds.map(k => ({ round: k, b: bByRound.get(k), c: cByRound.get(k) }))
      .filter(({ b, c }) => b.taskSuccess && c.taskSuccess && Number.isFinite(b.endToEndMs) && Number.isFinite(c.endToEndMs))
    const bPairTimes = bothSuccess.map(x => x.b.endToEndMs)
    const cPairTimes = bothSuccess.map(x => x.c.endToEndMs)
    const bPairMed = nearestRank(bPairTimes, 0.5)
    const cPairMed = nearestRank(cPairTimes, 0.5)
    const pairRed = red(bPairMed, cPairMed)

    // 模型指令时延（毫秒）：双方成功轮中每轮完整指令时延合计的中位数（与请求次数分开）
    const bInstRounds = bothSuccess.map(x => roundInstructionSum(x.b)).filter(Number.isFinite)
    const cInstRounds = bothSuccess.map(x => roundInstructionSum(x.c)).filter(Number.isFinite)
    const bInstMed = nearestRank(bInstRounds, 0.5)
    const cInstMed = nearestRank(cInstRounds, 0.5)
    const instRed = red(bInstMed, cInstMed)

    // 模型请求次数（次/轮）：双方成功轮中主辅合计请求次数的中位数；llm/retry 已在 extract 中只作计数提示不重复加
    const knownReqPairs = bothSuccess.filter(x => Number.isFinite(x.b.mainAuxRequests) && Number.isFinite(x.c.mainAuxRequests))
    const reqAllKnown = bothSuccess.length > 0 && knownReqPairs.length === bothSuccess.length
    const bReqMed = reqAllKnown ? nearestRank(knownReqPairs.map(x => x.b.mainAuxRequests), 0.5) : null
    const cReqMed = reqAllKnown ? nearestRank(knownReqPairs.map(x => x.c.mainAuxRequests), 0.5) : null
    const mainAuxRed = red(bReqMed, cReqMed)

    // 总请求（含专用模型）完整性：必须每一双方成功轮都有完整遥测 totalRequestsComplete 与非空 totalRequests
    const totalReqComplete = reqAllKnown && bothSuccess.every(x =>
      x.b.totalRequestsComplete === true && x.c.totalRequestsComplete === true &&
      Number.isFinite(x.b.totalRequests) && Number.isFinite(x.c.totalRequests))
    const bTotMed = totalReqComplete ? nearestRank(bothSuccess.map(x => x.b.totalRequests), 0.5) : null
    const cTotMed = totalReqComplete ? nearestRank(bothSuccess.map(x => x.c.totalRequests), 0.5) : null
    const totRed = totalReqComplete ? red(bTotMed, cTotMed) : null

    // 达标判定：总请求不全时 requestMeets70 必须为 null（不可判达标），绝不拿部分主辅计数冒充总请求达标
    const requestMeets70 = (totalReqComplete && totRed !== null && Number.isFinite(totRed)) ? totRed >= 0.70 : null
    const notLower = (bSum.completionRate !== null && cSum.completionRate !== null) ? cSum.completionRate >= bSum.completionRate : null
    const minPairReq = protocol.targets?.minPairsPerScenario ?? 30
    const enoughPairs = bothSuccess.length >= minPairReq
    const undecidable = []
    if (pairRed === null) undecidable.push('端到端分母缺失或为 0 / 缺双方成功对')
    if (requestMeets70 === null) undecidable.push('总请求遥测不全、专用模型请求未知或次数缺失，不可判总请求次数降幅达标')
    if (!enoughPairs) undecidable.push('双方成功配对数 ' + bothSuccess.length + ' 少于建议/预登记门槛 ' + minPairReq)
    if (!coverageComplete) undecidable.push('双方存在漏跑的预登记轮次/slot，预登记覆盖不完整')
    if (notLower !== true) undecidable.push('候选任务成功率低于旧版或无法核对，正确性/成功率退化不得判速度通过')

    out.scenarios[sc] = {
      baseline: bSum,
      candidate: cSum,
      pairing: {
        pairedRounds: rounds.length,
        rounds,
        bothSuccessPairs: bothSuccess.length,
        minPairRequired: minPairReq,
        enoughPairs,
        coverageComplete,
        missingBaselineSlots,
        missingCandidateSlots,
      },
      bothSuccessEndToEnd: { unit: 'ms', n: bothSuccess.length, baselineMedianMs: bPairMed, candidateMedianMs: cPairMed },
      modelInstructionMs: {
        unit: 'ms',
        basis: '双方成功轮内每轮完整指令时延合计（completeInstructionMs 之和）的中位数；与请求次数严格分开',
        baselineMedianMs: bInstMed,
        candidateMedianMs: cInstMed,
        reduction: instRed,
      },
      modelRequests: {
        unit: '次/轮',
        basis: '每个配对成功轮的主辅合计请求次数（主模型 responses+failedAttempts 含失败尝试；llm/retry 不重复计；加已知辅助请求）',
        baselineMedianMainAux: bReqMed,
        candidateMedianMainAux: cReqMed,
        mainAuxReduction: mainAuxRed,
        totalRequestsComplete: totalReqComplete,
        totalRequestMedians: totalReqComplete ? { baseline: bTotMed, candidate: cTotMed, reduction: totRed } : { baseline: null, candidate: null, reduction: null },
      },
      speed: {
        endToEndReduction: pairRed,
        endToEndMeets70: pairRed === null ? null : pairRed >= 0.70,
        modelInstructionMsReduction: instRed,
        requestReduction: totRed,
        requestMeets70,
        advisoryVerdict: ((pairRed !== null && pairRed < 0.70) || requestMeets70 === false) ? '未通过'
          : (undecidable.length ? '证据不足' : '通过'),
        undecidableReason: undecidable.length ? undecidable.join('；') : null,
      },
      correctness: {
        baselineCompletionRate: bSum.completionRate,
        candidateCompletionRate: cSum.completionRate,
        notLower,
      },
      coverage: {
        status: (enoughPairs && coverageComplete && notLower === true) ? '通过' : '证据不足',
        coverageComplete,
        bothSuccessPairs: bothSuccess.length,
        requiredPairs: minPairReq,
        taskSuccessNotLower: notLower,
      },
      degraded: pairRed !== null ? pairRed < 0 : (bSum.successEndToEnd.p50 !== null && cSum.successEndToEnd.p50 !== null ? cSum.successEndToEnd.p50 > bSum.successEndToEnd.p50 : null),
    }
  }
  return out
}