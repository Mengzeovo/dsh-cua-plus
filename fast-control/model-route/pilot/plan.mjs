// 订阅专用小样本路线、端点、合成样本与配额常量。纯模块：不读文件、环境、凭据或网络。

export const PILOT_PERMIT_ID = '2026-12-24-subscription-only'
export const PILOT_ROUTE_KEYS = Object.freeze(['huoshan/deepseek-v4.1-flash-1214', 'kimi-coding/k3.2-flash'])
export const PILOT_LIMITS = Object.freeze({
  maxPerRoute: 3, maxTotalCalls: 6,
  maxInputBytes: 2048, maxOutputTokens: 512, timeoutMs: 20000, maxHistoryTurns: 2, maxCalls: 3,
  maxKeyChars: 512,
})

const TARGET_DEFS = Object.freeze({
  'huoshan/deepseek-v4.1-flash-1214': Object.freeze({
    routeKey: 'huoshan/deepseek-v4.1-flash-1214', provider: 'huoshan', model: 'deepseek-v4.1-flash-1214',
    reasoningEffort: 'low', refName: 'PILOT_HUOSHAN_SUBSCRIPTION_KEY', displayName: 'Volcengine Ark Coding Plan (pilot subscription)',
    products: Object.freeze({
      coding: 'https://ark.cn-beijing.volces.com/api/coding/v3',
      'agent-plan': 'https://ark.cn-beijing.volces.com/api/plan/v3',
    }),
  }),
  'kimi-coding/k3.2-flash': Object.freeze({
    routeKey: 'kimi-coding/k3.2-flash', provider: 'kimi-coding', model: 'k3.2-flash',
    reasoningEffort: 'low', refName: 'PILOT_KIMI_CODING_SUBSCRIPTION_KEY', displayName: 'Kimi Code China subscription (pilot)',
    baseURL: 'https://api.kimi.com/coding/v1', productLabel: 'kimi-code',
  }),
})

const S1 = Object.freeze({
  subgoal: '合成情境S1：选择唯一的确认下载按钮',
  candidates: Object.freeze([
    Object.freeze({ role: 'button', label: '确认下载', state: 'enabled' }),
    Object.freeze({ role: 'button', label: '取消', state: 'enabled' }),
  ]),
})
const S2 = Object.freeze({
  subgoal: '合成情境S2：在新任务中选择唯一的核对文号按钮',
  candidates: Object.freeze([
    Object.freeze({ role: 'button', label: '跳过核对', state: 'enabled' }),
    Object.freeze({ role: 'button', label: '核对文号', state: 'enabled' }),
  ]),
})
const EXPECTED_INDEX = Object.freeze([0, 0, 1])

export class PilotPlanError extends Error {
  constructor(code, message = code) {
    super(message)
    this.name = 'PilotPlanError'
    this.code = code
  }
}
const fail = (code, msg) => { throw new PilotPlanError(code, msg) }

export function resolveRouteTarget(routeKey, options = {}) {
  const def = TARGET_DEFS[routeKey]
  if (!def) fail('ROUTE_NOT_IN_PLAN', '只允许两条预登记订阅候选路线')
  const opts = options && typeof options === 'object' ? options : {}
  if ('baseURL' in opts || 'url' in opts || 'endpoint' in opts) fail('ENDPOINT_OVERRIDE_FORBIDDEN', '禁止覆盖订阅专用端点')
  if (opts.reasoningEffort !== undefined && opts.reasoningEffort !== 'low') fail('EFFORT_NOT_ALLOWED', '仅允许 low 档位')
  if (def.products) {
    const product = opts.product === undefined ? 'coding' : opts.product
    if (typeof product !== 'string' || !Object.hasOwn(def.products, product)) fail('INVALID_PRODUCT', '火山产品只能显式选择 coding 或 agent-plan，禁止自动探测')
    return Object.freeze({
      routeKey: def.routeKey, provider: def.provider, model: def.model, reasoningEffort: 'low',
      refName: def.refName, displayName: def.displayName, product, baseURL: def.products[product],
    })
  }
  if (opts.product !== undefined) fail('PRODUCT_NOT_SUPPORTED', 'Kimi Code 路线不接受产品切换参数')
  return Object.freeze({
    routeKey: def.routeKey, provider: def.provider, model: def.model, reasoningEffort: 'low',
    refName: def.refName, displayName: def.displayName, product: def.productLabel, baseURL: def.baseURL,
  })
}

export function buildPiAiProfile(target) {
  const def = TARGET_DEFS[target?.routeKey]
  if (!def || target.baseURL !== resolveRouteTarget(target.routeKey, target.product && target.product !== def.productLabel ? { product: target.product } : {}).baseURL) {
    fail('INVALID_ROUTE_TARGET', '路线目标未通过订阅端点复核')
  }
  const modelCompat = target.provider === 'kimi-coding'
    ? { maxTokensField: 'max_tokens', supportsReasoningEffort: true, thinkingFormat: 'openai', supportsStore: false }
    : { maxTokensField: 'max_tokens', supportsReasoningEffort: true, thinkingFormat: 'deepseek', supportsStore: false }
  return {
    displayName: def.displayName,
    ...(target.provider === 'kimi-coding' ? {} : { api: 'openai-completions' }),
    baseURL: target.baseURL,
    apiKeyEnv: target.refName,
    retryPolicy: { mode: 'normal', maxRetries: 0 },
    models: [{ id: target.model, name: def.model, reasoningEfforts: { low: 'low' }, compat: modelCompat }],
  }
}

export function buildPilotGrant(target, nowMs = Date.now()) {
  return Object.freeze({
    enabled: true,
    permissionId: PILOT_PERMIT_ID,
    permissionSource: 'user-explicit-task-optin',
    route: Object.freeze({ provider: target.provider, model: target.model }),
    dataDestination: target.provider,
    reasoningEffort: 'low',
    reasoningEfforts: Object.freeze(['low']),
    maxInputBytes: PILOT_LIMITS.maxInputBytes,
    maxOutputTokens: PILOT_LIMITS.maxOutputTokens,
    timeoutMs: PILOT_LIMITS.timeoutMs,
    maxHistoryTurns: PILOT_LIMITS.maxHistoryTurns,
    maxCalls: PILOT_LIMITS.maxCalls,
    expiresAtMs: nowMs + 10 * 60 * 1000,
  })
}

export function syntheticInputForSlot(slotIndex) {
  if (!Number.isInteger(slotIndex) || slotIndex < 0 || slotIndex > 2) fail('INVALID_SLOT', '槽位必须为 0、1 或 2')
  return structuredClone(slotIndex === 2 ? S2 : S1)
}

export function slotStepId(routeKey, slotIndex) {
  if (!TARGET_DEFS[routeKey]) fail('ROUTE_NOT_IN_PLAN')
  if (!Number.isInteger(slotIndex) || slotIndex < 0 || slotIndex > 2) fail('INVALID_SLOT')
  return `pilot-v1:${routeKey}:s${slotIndex}`
}

export function slotDescriptor(routeKey, slotIndex) {
  if (!TARGET_DEFS[routeKey]) fail('ROUTE_NOT_IN_PLAN')
  if (!Number.isInteger(slotIndex) || slotIndex < 0 || slotIndex > 2) fail('INVALID_SLOT')
  return Object.freeze({
    slotIndex, attemptIndex: slotIndex, stepId: slotStepId(routeKey, slotIndex),
    isNewTask: slotIndex === 2, expectedIndex: EXPECTED_INDEX[slotIndex], input: syntheticInputForSlot(slotIndex),
  })
}
