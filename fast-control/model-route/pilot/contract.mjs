// 本许可固定锚点、固定持久账本目录与严格白名单摘要脱敏（不复制子进程任意字段）。

export const PILOT_FIXED_DSH_INSTALL_DIR = 'E:/DeepseekHarness/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh'
export const PILOT_FIXED_ELECTRON_EXE = 'E:/DeepseekHarness/DeepSeek Harness.exe'
export const PILOT_FIXED_LEDGER_BASE = 'D:/0-CodeVault/dsh-cua-plus/.scratch/v0.3.0-fast-control/evidence/subscription-pilot'
export const PILOT_FIXED_LEDGER_DIR = PILOT_FIXED_LEDGER_BASE + '/2026-12-24-subscription-only'

const SAFE_CODE_RE = /^[A-Z][A-Z0-9_]{0,63}$/
const SAFE_STEP_ID_RE = /^[A-Za-z0-9._:/#-]{1,128}$/
const SAFE_MODEL_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/
const OUTCOMES = new Set(['proposal', 'refused', 'failed', 'invalid-output', 'timeout', 'cancelled', 'unknown'])
const KINDS = new Set(['choose', 'stop', 'handoff'])
const VERIFY_STATES = new Set([
  'confirmed-response', 'model-seen-unusable', 'unknown-model', 'model-mismatch', 'http-failure', 'network-failure',
  'not-dispatched-refused', 'not-dispatched-cancelled', 'not-dispatched-failed',
])
const STOP_REASONS_EXTRA = new Set(['ROUTE_ALREADY_ATTEMPTED_NO_RESUME', 'NO_PENDING_SLOTS', 'COMPLETED', 'STEP_NOT_PROPOSAL', 'SIGNAL_ABORTED', 'LEDGER_HALTED'])

const intOrNull = (v, min = 0, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(v) && v >= min && v <= max ? v : null
const codeOrUnknown = (v) => typeof v === 'string' && SAFE_CODE_RE.test(v) ? v : 'UNKNOWN'
const stopCode = (v) => codeOrUnknown(v) !== 'UNKNOWN' ? codeOrUnknown(v) : (typeof v === 'string' && STOP_REASONS_EXTRA.has(v) ? v : 'UNKNOWN')
const safeModelId = (v) => typeof v === 'string' && SAFE_MODEL_ID_RE.test(v) ? v : null
const boolOrNull = (v) => typeof v === 'boolean' ? v : null

function sanitizeUsage(u) {
  if (!u || typeof u !== 'object') return null
  return { inputTokens: intOrNull(u.inputTokens), outputTokens: intOrNull(u.outputTokens) }
}

export function sanitizePilotStep(s) {
  if (!s || typeof s !== 'object') return null
  const slotIndex = intOrNull(s.slotIndex, 0, 2)
  if (slotIndex === null) return null
  return {
    slotIndex,
    stepId: typeof s.stepId === 'string' && SAFE_STEP_ID_RE.test(s.stepId) ? s.stepId : null,
    outcome: OUTCOMES.has(s.outcome) ? s.outcome : 'unknown',
    code: codeOrUnknown(s.code),
    durationMs: intOrNull(s.durationMs, 0, 3600000) ?? 0,
    usage: sanitizeUsage(s.usage),
    proposalKind: KINDS.has(s.proposalKind) ? s.proposalKind : null,
    candidateIndex: intOrNull(s.candidateIndex, 0, 31),
    matchesExpected: boolOrNull(s.matchesExpected),
    httpAttempts: intOrNull(s.httpAttempts, 0, 6),
    blockedExtraFetches: intOrNull(s.blockedExtraFetches, 0, 10),
    httpStatus: intOrNull(s.httpStatus, 100, 599),
    returnedModel: safeModelId(s.returnedModel),
    requestConfigVerified: boolOrNull(s.requestConfigVerified),
    verificationState: VERIFY_STATES.has(s.verificationState) ? s.verificationState : null,
    possiblyDispatched: boolOrNull(s.possiblyDispatched),
  }
}

export function sanitizePilotSummary(raw, expected) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  if (raw.routeKey !== expected.routeKey || raw.model !== expected.model || raw.baseURL !== expected.baseURL) return null
  if (raw.reasoningEffort !== 'low') return null
  const steps = Array.isArray(raw.steps) ? raw.steps.slice(0, 3).map(sanitizePilotStep).filter(Boolean) : []
  const skippedSlots = Array.isArray(raw.skippedSlots) ? raw.skippedSlots.slice(0, 3).map((s) => ({
    slotIndex: intOrNull(s?.slotIndex, 0, 2), reasonCode: codeOrUnknown(s?.reasonCode),
  })).filter((s) => s.slotIndex !== null) : []
  return {
    routeKey: expected.routeKey, product: expected.product, baseURL: expected.baseURL,
    model: expected.model, reasoningEffort: 'low',
    steps, skippedSlots, stopReason: stopCode(raw.stopReason),
    routeCountBefore: intOrNull(raw.routeCountBefore, 0, 3),
    routeCountAfter: intOrNull(raw.routeCountAfter, 0, 3),
    totalAdmittedBefore: intOrNull(raw.totalAdmittedBefore, 0, 6),
    totalAdmittedAfter: intOrNull(raw.totalAdmittedAfter, 0, 6),
    httpAttemptsTotal: intOrNull(raw.httpAttemptsTotal, 0, 6),
    fetchStubbed: raw.fetchStubbed === true,
    realModelTested: raw.realModelTested === true,
    confirmedModelResponses: intOrNull(raw.confirmedModelResponses, 0, 3) ?? 0,
    modelHitStatus: ['confirmed', 'unknown', 'refused', 'failed', 'not-dispatched'].includes(raw.modelHitStatus) ? raw.modelHitStatus : 'unknown',
    policySource: 'local-isolated:subagentModelSelection',
    policyAllowedRoutes: Array.isArray(raw.policyAllowedRoutes) ? raw.policyAllowedRoutes.slice(0, 4).map((r) => ({ provider: safeModelId(r?.provider), model: safeModelId(r?.model) })).filter((r) => r.provider && r.model) : [],
    dailyHostPolicyInherited: false,
    mainSessionInvariantEvidence: 'not-applicable-isolated-process',
    dshVersion: raw.dshVersion === '0.3.0-rc.4' ? '0.3.0-rc.4' : null,
  }
}

export const WORKER_ERROR_WHITELIST = Object.freeze(new Set([
  'MISSING_OR_INVALID_KEY', 'INVALID_ROUTE_TARGET', 'INVALID_LEDGER_DIR', 'INVALID_DSH_INSTALL', 'DSH_VERSION_MISMATCH',
  'ELECTRON_NODE_REQUIRED', 'INVALID_JOB_INPUT', 'JOB_TOO_LARGE', 'ROUTE_NOT_IN_PLAN', 'ENDPOINT_OVERRIDE_FORBIDDEN',
  'EFFORT_NOT_ALLOWED', 'INVALID_PRODUCT', 'PRODUCT_NOT_SUPPORTED', 'LEDGER_LOCKED', 'LEDGER_CORRUPT', 'LEDGER_PERMIT_MISMATCH',
  'LEDGER_CONFIG_MISMATCH', 'WORKER_HANDSHAKE_FAILED', 'DIRECT_WORKER_RUN_FORBIDDEN', 'UNEXPECTED_JOB_FIELD', 'PILOT_WORKER_FAILED',
]))
