// 05 批内让权纯策略：默认关闭、窄动作白名单、参数与结果分类。零宿主包静态依赖，可被 Node 与 esbuild 直接使用。

export const BUSINESS_ALLOWED_METHODS = Object.freeze(['setValue', 'invoke', 'typeText', 'pressKey'])
export const RELEASE_METHODS = Object.freeze(['sendKeyEvent', 'toggleMouse'])
export const READ_METHODS = Object.freeze(['getState', 'listWindows', 'listActions', 'getActionSchema'])
export const BUSY_CODES = Object.freeze(['USER_ACTIVE', 'INPUT_GAP_TIMEOUT', 'DESKTOP_QUEUE_TIMEOUT'])
export const KNOWN_ERROR_CODES = Object.freeze([
  ...BUSY_CODES,
  'BATCH_GUARD_STOPPED', 'APP_ACCESS_REVOKED', 'APP_ACCESS_REQUIRED', 'APP_ACCESS_DENIED',
  'NATIVE_CANCELLED', 'NATIVE_TIMEOUT', 'NATIVE_CLOSED', 'NATIVE_EOF', 'NATIVE_EXITED', 'NATIVE_IO',
  'ABORTED_BEFORE_DISPATCH', 'ABORTED', 'SESSION_LOCKED', 'PERMISSION_DENIED', 'STALE_APP', 'STALE_SNAPSHOT',
  'WINDOW_CHANGED', 'FOREGROUND_REQUIRED', 'GUARD_NOT_FOUND',
  'VERIFICATION_REQUIRED', 'VERIFICATION_PREEXISTING',
])

const KNOWN_SET = new Set(KNOWN_ERROR_CODES)
const BUSY_SET = new Set(BUSY_CODES)
const READ_SET = new Set(READ_METHODS)
const ALLOWED_SET = new Set(BUSINESS_ALLOWED_METHODS)
const ID_RE = /^[A-Za-z0-9_-]{1,128}$/
const WIN_RE = /^[1-9][0-9]*$/

export function extractErrorCode(message) {
  const text = String(message ?? '')
  const s = text.startsWith('Error: ') ? text.slice(7) : text
  // 锚定消息前缀机器码，避免正文或包装日志中仅提到 USER_ACTIVE 等字样被误当作准入/停发错误码
  for (const code of KNOWN_ERROR_CODES) if (s.startsWith(code + ':')) return code
  if (/tool call aborted before dispatch|ABORTED_BEFORE_DISPATCH/i.test(s)) return 'ABORTED_BEFORE_DISPATCH'
  if (/ABORT_ERR|operation was aborted|operation cancelled|native operation cancelled/i.test(s)) return 'ABORTED'
  return 'UNKNOWN_ERROR'
}

export const isReleaseAction = (method, direction) => RELEASE_METHODS.includes(method) && direction === 'up'
export const isTaskBusinessMethod = method => ALLOWED_SET.has(method)

/** 程序内外层读取共享的错误归类：只有明确证明未派发的失败才标 dispatched=false；其余一律结果未知，绝不补发。 */
export function classifyToolFailure({ message, code, dispatched } = {}) {
  const c = code && KNOWN_SET.has(code) ? code : extractErrorCode(message)
  const text = String(message ?? '')
  const definitelyNotDispatched = dispatched === false || c === 'ABORTED_BEFORE_DISPATCH' || c === 'BATCH_GUARD_STOPPED'
    || (BUSY_SET.has(c) && /was not performed/i.test(text))
  return { code: c, busy: BUSY_SET.has(c) && definitelyNotDispatched, definitelyNotDispatched }
}

function plainObject(v) { return v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype }

function sanitizeStepParams(params, appHandle, windowId, method) {
  if (!plainObject(params)) return { error: { code: 'INVALID_TASK_PARAMS', message: `${method} 参数必须为普通对象` } }
  if (params.useSystemInput === true) return { error: { code: 'SYSTEM_INPUT_FORBIDDEN', message: '快速路径禁止升级 useSystemInput' } }
  if (params.appHandle !== undefined && params.appHandle !== appHandle)
    return { error: { code: 'TARGET_MISMATCH', message: '步骤参数 appHandle 与绑定目标不一致' } }
  if (params.windowId !== undefined && String(params.windowId) !== windowId)
    return { error: { code: 'TARGET_MISMATCH', message: '步骤参数 windowId 与绑定目标窗口不一致' } }
  const out = {}
  for (const [k, v] of Object.entries(params)) {
    if (k === 'appHandle' || k === 'windowId' || k === 'snapshotId' || k === 'useSystemInput') continue
    if (!/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(k)) return { error: { code: 'INVALID_TASK_PARAMS', message: `参数名不合法: ${k}` } }
    if (typeof v === 'string') {
      if (v.length > 4096) return { error: { code: 'INVALID_TASK_PARAMS', message: '文本参数超过长度上限' } }
      out[k] = v
    } else if (typeof v === 'number' && Number.isFinite(v)) out[k] = v
    else if (typeof v === 'boolean') out[k] = v
    else if (Array.isArray(v) && v.every(x => typeof x === 'string' && x.length <= 32) && v.length <= 16) out[k] = [...v]
    else return { error: { code: 'INVALID_TASK_PARAMS', message: `参数类型不允许: ${k}` } }
  }
  if (method === 'setValue' && (typeof out.value !== 'string' && typeof out.value !== 'number'))
    return { error: { code: 'INVALID_TASK_PARAMS', message: 'setValue 需要字符串或数值 value' } }
  if (method === 'typeText' && typeof out.text !== 'string')
    return { error: { code: 'INVALID_TASK_PARAMS', message: 'typeText 需要字符串 text' } }
  if (method === 'pressKey' && typeof out.key !== 'string')
    return { error: { code: 'INVALID_TASK_PARAMS', message: 'pressKey 需要字符串 key' } }
  if ((method === 'setValue' || method === 'invoke') && typeof out.elementId !== 'string')
    return { error: { code: 'INVALID_TASK_PARAMS', message: `${method} 需要明确 elementId 以便重新观察核对` } }
  return { params: out }
}

/**
 * 校验两步任务输入。注意：optIn.enabled 与 explicit source 只是显式选择标记，
 * 真正的窗口授权稍后由原生 arm 反查实时已授权连接 + tools.cua 实读双重证明，绝不凭布尔自报放行。
 */
export function validateTaskInput(input) {
  const fail = (code, message) => ({ ok: false, code, message })
  if (!plainObject(input)) return fail('INVALID_TASK_INPUT', '任务输入必须为普通对象')
  const allowedKeys = new Set(['taskId', 'optIn', 'appHandle', 'windowId', 'steps', 'waitBeforeSecond', 'deadlineMs', 'busyRetry', 'agent', 'signal', 'otherWindowId', 'topologyKind'])
  for (const k of Object.keys(input)) if (!allowedKeys.has(k)) return fail('INVALID_TASK_INPUT', `不允许的顶层字段: ${k}`)
  if (typeof input.taskId !== 'string' || !ID_RE.test(input.taskId)) return fail('INVALID_TASK_INPUT', 'taskId 须为 1-128 位字母数字短横线下划线')
  if (!plainObject(input.optIn) || input.optIn.enabled !== true || input.optIn.source !== 'explicit-task-optin')
    return fail('TASK_OPT_IN_REQUIRED', '缺少显式任务级快速执行选择 optIn{enabled:true, source:"explicit-task-optin"}')
  if (input.topologyKind === 'browser-two-tabs' || (input.otherWindowId !== undefined && String(input.otherWindowId) === String(input.windowId)))
    return fail('SAME_WINDOW_TAB_REFUSED', '同一顶层窗口内不同标签不能当作隔离空间，快速批次拒绝启动')
  if (typeof input.appHandle !== 'string' || !input.appHandle || input.appHandle.length > 256) return fail('INVALID_TASK_INPUT', 'appHandle 无效')
  if (typeof input.windowId !== 'string' || !WIN_RE.test(input.windowId)) return fail('INVALID_TASK_INPUT', 'windowId 必须为正整数字符串')
  if (!Array.isArray(input.steps) || input.steps.length !== 2) return fail('INVALID_TASK_INPUT', '最短路径要求且仅要求 steps[2]')

  const steps = []
  for (let i = 0; i < 2; i++) {
    const raw = input.steps[i]
    if (!plainObject(raw) || !ALLOWED_SET.has(raw.method))
      return fail('METHOD_NOT_ALLOWED', `步骤 ${i + 1} 方法不在后台快速白名单内: ${String(raw?.method)}`)
    const sp = sanitizeStepParams(raw.params ?? {}, input.appHandle, input.windowId, raw.method)
    if (sp.error) return fail(sp.error.code, sp.error.message)
    if (typeof raw.verifyContains !== 'string' || raw.verifyContains.trim().length === 0 || raw.verifyContains.length > 200)
      return fail('VERIFICATION_REQUIRED', '每步必须提供非空 verifyContains（1-200 字）作为本轮新增结果证据，禁止无条件判成功')
    const verifyContains = raw.verifyContains
    steps.push(Object.freeze({ method: raw.method, params: Object.freeze(sp.params), verifyContains }))
  }

  let waitBeforeSecond = null
  if (input.waitBeforeSecond !== undefined && input.waitBeforeSecond !== null) {
    const w = input.waitBeforeSecond
    if (!plainObject(w) || typeof w.containsText !== 'string' || w.containsText.length < 1 || w.containsText.length > 200
      || !Number.isInteger(w.timeoutMs) || w.timeoutMs < 50 || w.timeoutMs > 10_000
      || !Number.isInteger(w.intervalMs) || w.intervalMs < 20 || w.intervalMs > 1000)
      return fail('INVALID_TASK_INPUT', 'waitBeforeSecond 参数超出有界范围')
    waitBeforeSecond = Object.freeze({ containsText: w.containsText, timeoutMs: w.timeoutMs, intervalMs: w.intervalMs })
  }

  const deadlineMs = input.deadlineMs ?? 15_000
  if (!Number.isInteger(deadlineMs) || deadlineMs < 1000 || deadlineMs > 60_000) return fail('INVALID_TASK_INPUT', 'deadlineMs 须在 1000-60000 之间')
  const busyRetryRaw = input.busyRetry ?? {}
  if (!plainObject(busyRetryRaw)) return fail('INVALID_TASK_INPUT', 'busyRetry 无效')
  const busyMaxRetries = busyRetryRaw.maxRetries ?? 1
  const busyRetryDelayMs = busyRetryRaw.delayMs ?? 150
  if (!Number.isInteger(busyMaxRetries) || busyMaxRetries < 0 || busyMaxRetries > 4 || !Number.isInteger(busyRetryDelayMs) || busyRetryDelayMs < 20 || busyRetryDelayMs > 2000)
    return fail('INVALID_TASK_INPUT', 'busyRetry 超出有界范围')

  return {
    ok: true,
    value: Object.freeze({
      taskId: input.taskId, appHandle: input.appHandle, windowId: input.windowId, steps: Object.freeze(steps),
      waitBeforeSecond, deadlineMs, busyRetry: Object.freeze({ maxRetries: busyMaxRetries, delayMs: busyRetryDelayMs }),
      guardDurationMs: Math.min(120_000, Math.max(10_000, deadlineMs + 10_000)),
    }),
  }
}

export const OUTCOME_LABELS = Object.freeze({
  'verified-completed': '已验证完成',
  'not-executed': '明确未执行',
  'yielded': '已让权',
  'needs-confirmation': '需确认',
  'cancelled': '已取消',
  'dispatched-unknown': '已派发但结果未知',
})

/** 终态判定（纯函数，供服务与测试共同核对，不引用模型或提示词）。 */
export function resolveTerminalState(summary) {
  if (summary.stopCategory === 'cancelled' || summary.stopReason === 'task-cancelled' || summary.cancelledByCaller) return { outcome: 'cancelled' }
  if (summary.inFlightBusinessAtStop || summary.unknownBusinessResults > 0) return { outcome: 'dispatched-unknown' }
  if (summary.stopCategory === 'takeover' || summary.stopCategory === 'other-agent' || summary.stopCategory === 'foreground-changed'
    || summary.stopCategory === 'window-changed' || summary.stopCategory === 'revoked' || summary.stopCategory === 'session-locked'
    || summary.stopCategory === 'disconnected' || summary.stopCategory === 'monitor-expired' || summary.stopCategory === 'foreground-unknown') {
    return { outcome: 'yielded' }
  }
  if ((summary.stopReason === 'VERIFICATION_PREEXISTING' || summary.stopReason === 'VERIFICATION_REQUIRED') && (summary.businessDispatchedCount ?? 0) === 0)
    return { outcome: 'not-executed' }
  if (summary.stopCategory === 'busy' || summary.stopCategory === 'condition-timeout' || summary.stopCategory === 'observation-stale'
    || summary.stopCategory === 'verification' || summary.stopReason === 'input-busy' || summary.busyRefused) {
    return { outcome: 'needs-confirmation' }
  }
  if (summary.completedCount === 2 && !summary.stopReason) return { outcome: 'verified-completed' }
  if (summary.businessDispatchedCount === 0) return { outcome: 'not-executed' }
  return { outcome: 'needs-confirmation' }
}
