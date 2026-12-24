import test from 'node:test'
import assert from 'node:assert/strict'
import { BUDGET_LIMITS, computeWorstCaseCostMicro, validatePriceQuote, validateUsageLimits } from '../../../../fast-control/model-route/pilot/budget.mjs'

const NOW = 1_800_000_000_000
const goodTokenQuote = () => ({ kind: 'token-price', currency: 'CNY', inputMicroPerMillion: 4_000_000, outputMicroPerMillion: 12_000_000, inputPriceBasis: 'uncached-standard', maxTokensEnforced: true, verifiedAtMs: NOW - 60_000, source: 'verified-price-sheet-1' })
const goodSubQuote = () => ({ kind: 'zero-extra-charge-subscription', maxExtraChargeMicro: 0, maxTokensEnforced: true, verifiedAtMs: NOW - 60_000, proofSource: 'membership-terms-check-1' })
const goodLimits = { maxInputBytes: 2048, maxOutputTokens: 80 }

test('B1 非缓存输入价与输出价计算单次最坏费用，含系统指令和包装余量且使用整数微人民币向上取整', () => {
  const v = validatePriceQuote(goodTokenQuote(), NOW)
  assert.equal(v.ok, true)
  const cost = computeWorstCaseCostMicro(goodTokenQuote(), goodLimits, NOW)
  // maxInputTokens 上界 = 2048 字节 + 1024 系统提示/信封/边界余量 = 3072（按 1 token/byte 保守上界）
  // 输入 3072 * 4 = 12288 微元，输出 80 * 12 = 960 微元，合计 13248 微元（0.013248 元）
  assert.equal(cost, 13248)
  assert.equal(BUDGET_LIMITS.maxTotalCostMicro, 5_000_000)
  // 非整除向上取整
  const q = { ...goodTokenQuote(), inputMicroPerMillion: 3, outputMicroPerMillion: 1 }
  assert.equal(computeWorstCaseCostMicro(q, goodLimits, NOW), Math.ceil(3072 * 3 / 1e6) + Math.ceil(80 * 1 / 1e6))
})

test('B2 未知、零/负单价、缓存优惠价冒充最坏价、过期报价一律拒绝且拒绝假单价', () => {
  assert.equal(validatePriceQuote(undefined, NOW).code, 'PRICE_UNKNOWN')
  assert.equal(validatePriceQuote({ ...goodTokenQuote(), inputMicroPerMillion: 0 }, NOW).code, 'PRICE_UNKNOWN')
  assert.equal(validatePriceQuote({ ...goodTokenQuote(), outputMicroPerMillion: -1 }, NOW).code, 'PRICE_UNKNOWN')
  assert.equal(validatePriceQuote({ ...goodTokenQuote(), inputPriceBasis: 'cached-hit' }, NOW).code, 'PRICE_UNKNOWN')
  assert.equal(validatePriceQuote({ ...goodTokenQuote(), currency: 'USD' }, NOW).code, 'PRICE_UNKNOWN')
  assert.equal(validatePriceQuote({ ...goodTokenQuote(), verifiedAtMs: NOW - 25 * 3600 * 1000 }, NOW).code, 'PRICE_STALE')
  assert.equal(validatePriceQuote({ ...goodTokenQuote(), verifiedAtMs: NOW + 10 * 60 * 1000 }, NOW).code, 'PRICE_STALE')
  assert.throws(() => computeWorstCaseCostMicro(undefined, goodLimits, NOW), (e) => e.code === 'PRICE_UNKNOWN')
})

test('B3 无有效输出 token 限额或超额输入/输出上限一律拒绝', () => {
  assert.equal(validatePriceQuote({ ...goodTokenQuote(), maxTokensEnforced: false }, NOW).code, 'USAGE_LIMIT_INVALID')
  assert.equal(validateUsageLimits({ maxInputBytes: 2048, maxOutputTokens: 0 }).code, 'USAGE_LIMIT_INVALID')
  assert.equal(validateUsageLimits({ maxInputBytes: 2048, maxOutputTokens: 81 }).code, 'USAGE_LIMIT_INVALID')
  assert.equal(validateUsageLimits({ maxInputBytes: 2049, maxOutputTokens: 80 }).code, 'USAGE_LIMIT_INVALID')
  assert.equal(validateUsageLimits({ maxInputBytes: '2048', maxOutputTokens: 80 }).code, 'USAGE_LIMIT_INVALID')
  assert.throws(() => computeWorstCaseCostMicro(goodTokenQuote(), { maxInputBytes: 2048, maxOutputTokens: 81 }, NOW), (e) => e.code === 'USAGE_LIMIT_INVALID')
})

test('B4 经证明会员零额外扣费可用且最坏额外费用为 0；无证明或证明不全拒绝', () => {
  const v = validatePriceQuote(goodSubQuote(), NOW)
  assert.equal(v.ok, true)
  assert.equal(computeWorstCaseCostMicro(goodSubQuote(), goodLimits, NOW), 0)
  assert.equal(validatePriceQuote({ ...goodSubQuote(), maxExtraChargeMicro: 1 }, NOW).code, 'SUBSCRIPTION_PROOF_INVALID')
  assert.equal(validatePriceQuote({ ...goodSubQuote(), proofSource: '含空格路径 D:/x' }, NOW).code, 'SUBSCRIPTION_PROOF_INVALID')
  assert.equal(validatePriceQuote({ ...goodSubQuote(), verifiedAtMs: NOW - 30 * 3600 * 1000 }, NOW).code, 'SUBSCRIPTION_PROOF_INVALID')
  assert.equal(validatePriceQuote({ ...goodSubQuote(), maxTokensEnforced: false }, NOW).code, 'USAGE_LIMIT_INVALID')
})
