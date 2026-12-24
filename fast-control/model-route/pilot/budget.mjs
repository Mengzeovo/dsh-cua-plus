export const BUDGET_LIMITS = Object.freeze({
  currency: 'CNY',
  microPerCny: 1_000_000,
  maxTotalCostMicro: 5_000_000,
  maxInputBytes: 2048,
  maxOutputTokens: 80,
  // 02 管理器 proposalPrompt() 实测 < 200 UTF-8 字节；此处预留 1024 字节覆盖系统指令、消息信封与 BOS/边界 token。
  systemAndFramingBytes: 1024,
  maxQuoteAgeMs: 24 * 60 * 60 * 1000,
  futureClockSkewMs: 5 * 60 * 1000,
})

const SAFE_SOURCE_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/
const MAX_REASONABLE_UNIT_PRICE_MICRO = 1_000_000_000 // 单百万 token 1000 元已远超任何候选 Flash 价，防溢出

export class PilotBudgetError extends Error {
  constructor(code, message = code) {
    super(message)
    this.name = 'PilotBudgetError'
    this.code = code
  }
}

function freshTimestamp(ts, nowMs) {
  return Number.isFinite(ts) && Number.isFinite(nowMs) && ts <= nowMs + BUDGET_LIMITS.futureClockSkewMs && ts >= nowMs - BUDGET_LIMITS.maxQuoteAgeMs
}

export function validateUsageLimits(limits = {}) {
  const { maxInputBytes, maxOutputTokens } = limits ?? {}
  if (!Number.isInteger(maxInputBytes) || maxInputBytes <= 0 || maxInputBytes > BUDGET_LIMITS.maxInputBytes) return { ok: false, code: 'USAGE_LIMIT_INVALID' }
  if (!Number.isInteger(maxOutputTokens) || maxOutputTokens <= 0 || maxOutputTokens > BUDGET_LIMITS.maxOutputTokens) return { ok: false, code: 'USAGE_LIMIT_INVALID' }
  return { ok: true, maxInputBytes, maxOutputTokens }
}

export function validatePriceQuote(quote, nowMs = Date.now()) {
  if (!quote || typeof quote !== 'object' || Array.isArray(quote)) return { ok: false, code: 'PRICE_UNKNOWN' }
  if (quote.maxTokensEnforced !== true) return { ok: false, code: 'USAGE_LIMIT_INVALID' }
  if (quote.kind === 'zero-extra-charge-subscription') {
    if (quote.maxExtraChargeMicro !== 0 || typeof quote.proofSource !== 'string' || !SAFE_SOURCE_RE.test(quote.proofSource) || !freshTimestamp(quote.verifiedAtMs, nowMs)) {
      return { ok: false, code: 'SUBSCRIPTION_PROOF_INVALID' }
    }
    return { ok: true, kind: quote.kind }
  }
  if (quote.kind !== 'token-price') return { ok: false, code: 'PRICE_UNKNOWN' }
  if (quote.currency !== BUDGET_LIMITS.currency || quote.inputPriceBasis !== 'uncached-standard') return { ok: false, code: 'PRICE_UNKNOWN' }
  if (!Number.isSafeInteger(quote.inputMicroPerMillion) || quote.inputMicroPerMillion <= 0 || quote.inputMicroPerMillion > MAX_REASONABLE_UNIT_PRICE_MICRO) return { ok: false, code: 'PRICE_UNKNOWN' }
  if (!Number.isSafeInteger(quote.outputMicroPerMillion) || quote.outputMicroPerMillion <= 0 || quote.outputMicroPerMillion > MAX_REASONABLE_UNIT_PRICE_MICRO) return { ok: false, code: 'PRICE_UNKNOWN' }
  if (typeof quote.source !== 'string' || !SAFE_SOURCE_RE.test(quote.source)) return { ok: false, code: 'PRICE_UNKNOWN' }
  if (!freshTimestamp(quote.verifiedAtMs, nowMs)) return { ok: false, code: 'PRICE_STALE' }
  return { ok: true, kind: quote.kind }
}

export function computeWorstCaseCostMicro(quote, limits, nowMs = Date.now()) {
  const u = validateUsageLimits(limits)
  if (!u.ok) throw new PilotBudgetError(u.code)
  const v = validatePriceQuote(quote, nowMs)
  if (!v.ok) throw new PilotBudgetError(v.code)
  if (v.kind === 'zero-extra-charge-subscription') return 0
  const maxInputTokens = u.maxInputBytes + BUDGET_LIMITS.systemAndFramingBytes
  const inputProduct = maxInputTokens * quote.inputMicroPerMillion
  const outputProduct = u.maxOutputTokens * quote.outputMicroPerMillion
  if (!Number.isSafeInteger(inputProduct) || !Number.isSafeInteger(outputProduct)) throw new PilotBudgetError('PRICE_UNKNOWN')
  return Math.ceil(inputProduct / BUDGET_LIMITS.microPerCny) + Math.ceil(outputProduct / BUDGET_LIMITS.microPerCny)
}
