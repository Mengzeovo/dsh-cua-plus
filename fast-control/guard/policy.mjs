// 05 批内让权纯策略：默认关闭、单节点可验证的窄动作白名单、参数与结果分类。零宿主包静态依赖，可被 Node 与 esbuild 直接使用。

// 仅 setValue 可按唯一目标节点的 value 属性精确验证；typeText/pressKey 依赖键盘焦点，invoke 无通用可回读单值，均不进入最小子集。
export const BUSINESS_ALLOWED_METHODS = Object.freeze(['setValue'])
export const RELEASE_METHODS = Object.freeze(['sendKeyEvent', 'toggleMouse'])
export const READ_METHODS = Object.freeze(['getState', 'listWindows', 'listActions', 'getActionSchema'])
export const BUSY_CODES = Object.freeze(['USER_ACTIVE', 'INPUT_GAP_TIMEOUT', 'DESKTOP_QUEUE_TIMEOUT'])
export const KNOWN_ERROR_CODES = Object.freeze([
  ...BUSY_CODES,
  'BATCH_GUARD_STOPPED', 'APP_ACCESS_REVOKED', 'APP_ACCESS_REQUIRED', 'APP_ACCESS_DENIED',
  'NATIVE_CANCELLED', 'NATIVE_TIMEOUT', 'NATIVE_CLOSED', 'NATIVE_EOF', 'NATIVE_EXITED', 'NATIVE_IO',
  'ABORTED_BEFORE_DISPATCH', 'ABORTED', 'SESSION_LOCKED', 'PERMISSION_DENIED', 'STALE_APP', 'STALE_SNAPSHOT',
  'WINDOW_CHANGED', 'FOREGROUND_REQUIRED', 'GUARD_NOT_FOUND', 'GUARD_STATUS_UNAVAILABLE',
  'GUARD_TARGET_UNAUTHORIZED', 'GUARD_TARGET_AMBIGUOUS', 'GUARD_TARGET_ALREADY_GUARDED', 'GUARD_FOREGROUND_UNKNOWN',
  'GUARD_BINDING_MISMATCH', 'GUARD_LEASE_MISMATCH', 'GUARD_STATUS_INVALID', 'GUARD_IN_FLIGHT_BUSY',
  'VERIFICATION_REQUIRED', 'VERIFICATION_PREEXISTING', 'VERIFICATION_UNPROVABLE',
  'TASK_DEADLINE_EXCEEDED', 'TARGET_NODE_AMBIGUOUS', 'ELEMENT_NOT_IN_FRESH_OBSERVATION', 'ELEMENT_NOT_FOUND',
  'METHOD_NOT_ALLOWED', 'FORBIDDEN_METHOD_IN_BATCH', 'DISPATCHED_UNKNOWN',
])

const ID_RE = /^[A-Za-z0-9_-]{1,128}$/
const WIN_RE = /^[1-9][0-9]*$/
const ELEMENT_RE = /^[A-Za-z0-9/_-]{1,128}$/

// 以下三个函数通过 toString() 内嵌进 PTC 程序：只引用上方数组常量，禁止引用模块私有 Set，确保宿主与程序内零漂移。
export function extractErrorCode(message) {
  const text = String(message ?? '')
  const s = text.startsWith('Error: ') ? text.slice(7) : text
  for (const code of KNOWN_ERROR_CODES) if (s.startsWith(code + ':') || s === code) return code
  if (s === 'tool call aborted before dispatch' || /ABORTED_BEFORE_DISPATCH/i.test(s)) return 'ABORTED_BEFORE_DISPATCH'
  if (s === 'tool call aborted' || /ABORT_ERR|operation was aborted|operation cancelled|native operation cancelled|tool call aborted/i.test(s)) return 'ABORTED'
  return 'UNKNOWN_ERROR'
}

export function classifyToolFailure({ message, code, detail: explicitDetail, dispatched } = {}) {
  const c = code && KNOWN_ERROR_CODES.includes(code) ? code : extractErrorCode(message)
  const text = String(message ?? '')
  let detail = typeof explicitDetail === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(explicitDetail) ? explicitDetail : null
  if (!detail && c === 'BATCH_GUARD_STOPPED') {
    const marker = 'BATCH_GUARD_STOPPED:'
    const idx = text.indexOf(marker)
    if (idx >= 0) {
      const tail = text.slice(idx + marker.length).trim()
      const token = (tail.split(/[\s(]/)[0] || '').trim()
      if (/^[A-Za-z0-9_-]{1,64}$/.test(token)) detail = token
    }
  }
  const definitelyNotDispatched = dispatched === false || c === 'ABORTED_BEFORE_DISPATCH' || c === 'BATCH_GUARD_STOPPED'
    || (BUSY_CODES.includes(c) && /was not performed/i.test(text))
  const disp = definitelyNotDispatched ? false : (typeof dispatched === 'boolean' ? dispatched : null)
  return { code: c, detail, busy: BUSY_CODES.includes(c) && definitelyNotDispatched, definitelyNotDispatched, dispatched: disp }
}

export function readNodeValue(tree, elementId) {
  const prefix = `- [${elementId}] `
  const lines = tree.split(/\r?\n/).map(l => l.trimStart()).filter(l => l.startsWith(prefix))
  if (lines.length !== 1) return { ok: false, reason: lines.length ? 'ambiguous' : 'missing' }
  // AccessibilityText.Format: role, flags, optional quoted name, then a JSON string value.
  const m = /^(\w+(?: (?:disabled|focused|(?:selected|expanded|valueWritable|selectionWritable)=\w+))*)(?: "(?:[^"\\]|\\.)*")? = ("(?:[^"\\]|\\.)*")(?= |$)/.exec(lines[0].slice(prefix.length))
  if (m) {
    const writable = /^Edit (?!.*\bdisabled\b).*\bvalueWritable=true\b/.test(m[1])
    try { return { ok: true, value: JSON.parse(m[2]), writable } } catch {}
  }
  return { ok: false, reason: 'no-value' }
}

export const isReleaseAction = (method, direction) => RELEASE_METHODS.includes(method) && direction === 'up'
export const isTaskBusinessMethod = method => BUSINESS_ALLOWED_METHODS.includes(method)

function plainObject(v) { return v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype }

function sanitizeStepParams(params, appHandle, windowId, method) {
  if (!plainObject(params)) return { error: { code: 'INVALID_TASK_PARAMS', message: `${method} 参数必须为普通对象` } }
  if (params.useSystemInput === true) return { error: { code: 'SYSTEM_INPUT_FORBIDDEN', message: '快速路径禁止升级 useSystemInput' } }
  if (params.modifiers !== undefined && params.modifiers !== null && (Array.isArray(params.modifiers) ? params.modifiers.length > 0 : params.modifiers !== '')) {
    return { error: { code: 'MODIFIERS_FORBIDDEN', message: '快速路径拒绝非空修饰键组合与无保护复合输入' } }
  }
  if (params.appHandle !== undefined && params.appHandle !== appHandle)
    return { error: { code: 'TARGET_MISMATCH', message: '步骤参数 appHandle 与绑定目标不一致' } }
  if (params.windowId !== undefined && String(params.windowId) !== windowId)
    return { error: { code: 'TARGET_MISMATCH', message: '步骤参数 windowId 与绑定目标窗口不一致' } }
  const out = {}
  for (const [k, v] of Object.entries(params)) {
    if (k === 'appHandle' || k === 'windowId' || k === 'snapshotId' || k === 'useSystemInput' || k === 'modifiers') continue
    if (!/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(k)) return { error: { code: 'INVALID_TASK_PARAMS', message: `参数名不合法: ${k}` } }
    if (typeof v === 'string') {
      if (v.length > 4096) return { error: { code: 'INVALID_TASK_PARAMS', message: '文本参数超过长度上限' } }
      out[k] = v
    } else if (typeof v === 'number' && Number.isFinite(v)) out[k] = v
    else if (typeof v === 'boolean') out[k] = v
    else return { error: { code: 'INVALID_TASK_PARAMS', message: `参数类型不允许: ${k}` } }
  }
  if (method === 'setValue' && (typeof out.value !== 'string' || out.value.length < 1 || out.value.length > 512 || /["\r\n\u0000-\u001f]/.test(out.value)))
    return { error: { code: 'VERIFICATION_UNPROVABLE', message: 'setValue 需要非空可精确比对的字符串 value（1-512 字，不含双引号/控制符）以便按目标节点验证' } }
  if (method === 'setValue' && (typeof out.elementId !== 'string' || !ELEMENT_RE.test(out.elementId)))
    return { error: { code: 'INVALID_TASK_PARAMS', message: 'setValue 需要明确且合法的 elementId 以便重新观察单节点核对' } }
  return { params: out }
}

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
    if (!plainObject(raw) || !ALLOWED_METHODS_SAFE(raw.method))
      return fail('METHOD_NOT_ALLOWED', `步骤 ${i + 1} 方法不在单节点可验证白名单内: ${String(raw?.method)}`)
    const sp = sanitizeStepParams(raw.params ?? {}, input.appHandle, input.windowId, raw.method)
    if (sp.error) return fail(sp.error.code, sp.error.message)
    steps.push(Object.freeze({ method: raw.method, params: Object.freeze(sp.params) }))
  }

  let waitBeforeSecond = null
  if (input.waitBeforeSecond !== undefined && input.waitBeforeSecond !== null) {
    const w = input.waitBeforeSecond
    if (!plainObject(w) || typeof w.elementId !== 'string' || !ELEMENT_RE.test(w.elementId)
      || typeof w.containsValue !== 'string' || w.containsValue.length < 1 || w.containsValue.length > 200
      || !Number.isInteger(w.timeoutMs) || w.timeoutMs < 50 || w.timeoutMs > 10_000
      || !Number.isInteger(w.intervalMs) || w.intervalMs < 20 || w.intervalMs > 1000)
      return fail('INVALID_TASK_INPUT', 'waitBeforeSecond 须指定 elementId 与 containsValue（目标节点 value 条件）及有界超时/间隔')
    waitBeforeSecond = Object.freeze({ elementId: w.elementId, containsValue: w.containsValue, timeoutMs: w.timeoutMs, intervalMs: w.intervalMs })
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
function ALLOWED_METHODS_SAFE(m) { return BUSINESS_ALLOWED_METHODS.includes(m) }

export function categoryForStopReason(reason) {
  const r = String(reason ?? '')
  if (r === 'user-takeover') return 'takeover'
  if (r === 'dialog-shown') return 'dialog-shown'
  if (r === 'peer-agent') return 'other-agent'
  if (['window-changed', 'GUARD_BINDING_MISMATCH', 'TARGET_MISMATCH', 'SAME_WINDOW_TAB_REFUSED', 'WINDOW_CHANGED'].includes(r)) return 'window-changed'
  if (['APP_ACCESS_REVOKED', 'APP_ACCESS_REQUIRED', 'APP_ACCESS_DENIED', 'PERMISSION_DENIED', 'grant-revoked', 'revoked'].includes(r)) return 'revoked'
  if (['session-locked', 'session-unknown', 'SESSION_LOCKED'].includes(r)) return 'session-locked'
  if (r === 'foreground-changed') return 'foreground-changed'
  if (r === 'foreground-unknown') return 'foreground-unknown'
  if (r === 'monitor-expired') return 'monitor-expired'
  if (r === 'TASK_DEADLINE_EXCEEDED') return 'deadline'
  if (['connection-closed', 'GUARD_STATUS_UNAVAILABLE', 'NATIVE_CLOSED', 'NATIVE_EOF', 'NATIVE_EXITED', 'NATIVE_IO', 'STALE_APP'].includes(r)) return 'disconnected'
  if (r === 'condition-timeout') return 'condition-timeout'
  if (BUSY_CODES.includes(r) || r === 'busy' || r === 'input-busy') return 'busy'
  if (['ELEMENT_NOT_IN_FRESH_OBSERVATION', 'TARGET_NODE_AMBIGUOUS'].includes(r)) return 'observation-stale'
  if (['VERIFICATION_PREEXISTING', 'VERIFICATION_REQUIRED', 'VERIFICATION_UNPROVABLE', 'verification-failed'].includes(r)) return 'verification'
  if (['task-cancelled', 'task-aborted', 'ABORTED', 'NATIVE_CANCELLED', 'cancelled', 'plugin-disposed'].includes(r)) return 'cancelled'
  return 'source-unknown'
}

export const OUTCOME_LABELS = Object.freeze({
  'verified-completed': '已验证完成',
  'not-executed': '明确未执行',
  'yielded': '已让权',
  'needs-confirmation': '需确认',
  'cancelled': '已取消',
  'dispatched-unknown': '已派发但结果未知',
})

/** 终态判定（纯函数）：未知派发/在途保护优先于取消标签，缺结果绝不归为未执行。 */
export function resolveTerminalState(summary) {
  if (summary.inFlightBusinessAtStop || summary.unknownBusinessResults > 0) return { outcome: 'dispatched-unknown' }
  if (summary.stopCategory === 'cancelled' || summary.stopReason === 'task-cancelled') return { outcome: 'cancelled' }
  if (summary.stopCategory === 'takeover' || summary.stopCategory === 'dialog-shown' || summary.stopCategory === 'other-agent' || summary.stopCategory === 'foreground-changed'
    || summary.stopCategory === 'window-changed' || summary.stopCategory === 'revoked' || summary.stopCategory === 'session-locked'
    || summary.stopCategory === 'disconnected' || summary.stopCategory === 'monitor-expired' || summary.stopCategory === 'foreground-unknown') {
    return { outcome: 'yielded' }
  }
  if (['VERIFICATION_PREEXISTING', 'VERIFICATION_REQUIRED', 'VERIFICATION_UNPROVABLE'].includes(summary.stopReason) && (summary.businessDispatchedCount ?? 0) === 0)
    return { outcome: 'not-executed' }
  if (summary.stopCategory === 'busy' || summary.stopCategory === 'condition-timeout' || summary.stopCategory === 'deadline' || summary.stopCategory === 'observation-stale'
    || summary.stopCategory === 'verification' || summary.busyRefused) {
    return { outcome: 'needs-confirmation' }
  }
  if (summary.completedCount === 2 && !summary.stopReason) return { outcome: 'verified-completed' }
  if ((summary.businessDispatchedCount ?? 0) === 0) return { outcome: 'not-executed' }
  return { outcome: 'needs-confirmation' }
}
