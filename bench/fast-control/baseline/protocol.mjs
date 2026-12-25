import assert from 'node:assert/strict'
import { SCENARIOS, taskTemplates, canonicalJson, sha256Text } from './tasks.mjs'

export { canonicalJson, sha256Text }

export const BASELINE_ENV = Object.freeze({
  dshVersion: '0.3.0-rc.4',
  plusVersion: '0.2.2',
  plusCommit: 'e417c971cffff76ce776121b6bb4977cb0375591',
  label: 'Plus v0.2.2 (e417c97)',
  providerEntry: 'cua-plus-windows',
})

// 建议口径目标：规格明确尚未承诺，正式批次前须另行获准样本量与预算。
export const SPEED_TARGETS = Object.freeze({
  advisory: true,
  reductionTarget: 0.70,
  minPairsPerScenario: 30,
  minDecisionSamples: 100,
  decisionP50Ms: 2000,
  decisionP95Ms: 5000,
})

const commitRe = /^[0-9a-f]{40}$/

export function createProtocol({
  model,
  candidateCommit = null,
  pairsPerScenario = 30,
  costCap,
  timeouts = {},
  warmPolicy = '新会话与新隔离 DSH_HOME 配置层；原生靶子/站点/下载目录按轮新建；不人为清空模型端缓存，配对交替并记录先后与冷热标记',
  taskSeed = 'v030-shared-task-seed-v1',
} = {}) {
  if (!model || typeof model.provider !== 'string' || !model.provider.trim() ||
      typeof model.model !== 'string' || !model.model.trim()) throw new Error('model.provider 与 model.model 必填')
  if (model.reasoningEffort !== undefined && model.reasoningEffort !== null && typeof model.reasoningEffort !== 'string') {
    throw new Error('model.reasoningEffort 必须是字符串或 null')
  }
  if (!Number.isSafeInteger(pairsPerScenario) || pairsPerScenario < 1 || pairsPerScenario > 1000) throw new Error('pairsPerScenario 必须是正整数')
  if (candidateCommit !== null) {
    if (!commitRe.test(candidateCommit)) throw new Error('candidateCommit 必须是 40 位小写提交哈希')
    if (candidateCommit === BASELINE_ENV.plusCommit) throw new Error('candidateCommit 不能与旧版相同')
  }
  if (!costCap || !(Number.isFinite(costCap.maxTotalTokens) && costCap.maxTotalTokens > 0 ||
      Number.isFinite(costCap.maxCostAmount) && costCap.maxCostAmount > 0)) {
    throw new Error('costCap 成本上限必须给出正的 maxTotalTokens 或 maxCostAmount（未批准预算填 approvedBudget:false）')
  }
  const t = {
    startupMs: timeouts.startupMs ?? 120000,
    taskMs: timeouts.taskMs ?? 1200000,
    modelStepMs: timeouts.modelStepMs ?? 180000,
  }
  for (const [k, v] of Object.entries(t)) if (!Number.isSafeInteger(v) || v <= 0) throw new Error('timeouts.' + k + ' 必须为正整数')

  if (typeof taskSeed !== 'string' || taskSeed.length < 4 || taskSeed.length > 128) throw new Error('taskSeed 必须是 4..128 位字符串')
  const slots = []
  let n = 0
  for (let round = 1; round <= pairsPerScenario; round++) {
    for (let s = 0; s < SCENARIOS.length; s++) {
      const scenario = SCENARIOS[s]
      // 同一场景同一轮（同一 pairKey）的两侧共享同一个封存种子与 roundToken。
      const pairSeed = sha256Text(canonicalJson({ taskSeed, scenario, round }))
      const roundToken = 'rt' + pairSeed.slice(0, 12)
      const pairKey = `${scenario}-r${round}`
      if (candidateCommit === null) {
        slots.push({ slot: `slot-${String(++n).padStart(4, '0')}`, scenario, round, side: 'baseline', positionInPair: 1, pairKey, taskSeed: pairSeed, roundToken })
      } else {
        // 配对交替先后：奇偶对交换 baseline / candidate 顺序
        const order = (round + s) % 2 === 1 ? ['baseline', 'candidate'] : ['candidate', 'baseline']
        order.forEach((side, idx) => slots.push({
          slot: `slot-${String(++n).padStart(4, '0')}`, scenario, round, side, positionInPair: idx + 1,
          pairKey, taskSeed: pairSeed, roundToken,
        }))
      }
    }
  }

  return {
    protocolVersion: 1,
    baseline: structuredClone(BASELINE_ENV),
    candidateCommit,
    model: { provider: model.provider, model: model.model, reasoningEffort: model.reasoningEffort ?? null },
    timeouts: t,
    warmPolicy,
    taskTemplates: taskTemplates(),
    taskBinding: {
      seedRule: '每个 (scenario, round) 由 taskSeed 哈希派生 pairSeed，并直接封存到两侧 slot.taskSeed / slot.roundToken',
      semanticCardHash: 'tasks.mjs#taskBindingHash（绑定 roundToken、F windowTitle/fields 或 D docNumbers/docs 哈希尺寸，排除本机端口与临时目录）',
      receiptBinding: 'receipt 必带执行时 protocolSha256、slot、pairKey、positionInPair、round、cardSha256，且与 protocol.slots 和 identity.side 一致',
    },
    slots,
    preregistration: {
      pairsPerScenario,
      orderRule: candidateCommit === null
        ? '01 基线按轮次轮转 F→D0→D1 串行执行，不并行占用测试机；slot 顺序预先封存'
        : '按 pairKey 配对交替先后（AB/BA 按 round+场景奇偶交换），slot 顺序预先封存，不跨场景借用',
      denominatorRule: '已启动轮次全部计入分母；有效失败、超时、报错均保留在总轮次与失败/超时计数中，不因慢或失败而剔除',
      validityRules: [
        '必须实际加载 Plus v0.2.2 (e417c97) 且为唯一 Windows 提供方，原版内置代跑或身份不明为证据不足',
        'DSH 版本必须等于 0.3.0-rc.4，模型提供方/型号/推理档位须与预登记一致',
        'systemInput=false、未锁屏、独立靶子回执齐全、清理完成；任一缺失标为证据不足',
        '结果判读只认靶子事件与目录文件回执，不认模型自述；结果不通过则任务成功率判 false',
        'provenance=replay 的回放样本绝不计入 measured 基线或提速结论',
        'receipt 自带执行时 protocolSha256/slot/pairKey/positionInPair/cardSha256，且通过 sessionId crossCheck、已观察模型/尝试与预算上限核对',
      ],
      costCap: { currency: costCap.currency ?? 'CNY', maxTotalTokens: costCap.maxTotalTokens ?? null, maxCostAmount: costCap.maxCostAmount ?? null, approvedBudget: costCap.approvedBudget === true },
      rerunRule: '09 必须重跑同期对照，不得直接复用本单（01）成绩作为最终候选对照',
      provenanceRule: '实测为 provenance=measured；离线回放或本地合成靶子样本为 provenance=replay，分开存放与统计',
    },
    targets: structuredClone(SPEED_TARGETS),
  }
}

export function sealProtocol(protocol) {
  assert.ok(protocol && protocol.protocolVersion === 1, 'protocolVersion 无效')
  const clean = structuredClone(protocol)
  delete clean.seal
  return { ...clean, seal: { algorithm: 'sha256', canonical: 'json-sorted-keys-v1', sha256: sha256Text(canonicalJson(clean)) } }
}

export function verifyProtocol(sealed) {
  assert.ok(sealed && typeof sealed === 'object' && sealed.seal?.algorithm === 'sha256', '缺少封存信息')
  const clean = structuredClone(sealed)
  const hash = clean.seal.sha256
  delete clean.seal
  if (hash !== sha256Text(canonicalJson(clean))) throw new assert.AssertionError({ message: '封存哈希不匹配：协议或任务模板在封存后被改动' })
  assert.ok(Array.isArray(clean.slots) && clean.slots.length > 0, '预登记 slot 顺序缺失')
  return true
}
