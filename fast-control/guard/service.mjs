// 05 批内让权：仅离线或隔离验证包显式构造，常规入口不引用本模块。
import { randomUUID } from 'node:crypto'
import {
  BUSINESS_ALLOWED_METHODS, BUSY_CODES, KNOWN_ERROR_CODES, OUTCOME_LABELS, READ_METHODS,
  categoryForStopReason, classifyToolFailure, extractErrorCode, isReleaseAction, isTaskBusinessMethod, resolveTerminalState, validateTaskInput,
} from './policy.mjs'
import { PROGRAM_MARKERS, buildPreflightProgram, buildTwoStepProgram } from './program.mjs'

const READ_SET = new Set(READ_METHODS)
const BUSY_SET = new Set(BUSY_CODES)
const KNOWN_SET = new Set(KNOWN_ERROR_CODES)
const sleep = ms => new Promise(r => setTimeout(r, ms))

const RECOVERY_BASE_ZH = Object.freeze([
  '恢复不会自动发生：必须重新获得应用授权并重新观察目标窗口。',
  '未确认结果或部分派发的步骤禁止整段重放，必须先核对目标窗口实际状态与归属对话框。',
  '任何恢复前重新核对目标 HWND/windowId、窗口实例、前台状态与锁屏状态。',
])

const RELEASE_NOTE_ZH = '宿主 cuaPrograms.releaseInputs(agent) 会释放整个 Agent 的已有按键，无任务级所有权；当前仅 setValue 步骤无显式按键 down，绝不向整 Agent 盲目释放'

function refusal(code, outcome, extra = {}) {
  return {
    taskId: extra.taskId ?? null,
    windowId: extra.windowId ?? null,
    appHandle: extra.appHandle ?? null,
    outcome,
    outcomeLabel: OUTCOME_LABELS[outcome] ?? outcome,
    stopReason: code,
    stopCategory: extra.stopCategory ?? categoryForStopReason(code),
    actorKind: extra.actorKind ?? null,
    lastVerifiedStep: 0,
    completedSteps: [],
    notExecutedSteps: extra.notExecutedSteps ?? (outcome === 'not-executed' ? [1, 2] : []),
    unknownOutcomeSteps: extra.unknownOutcomeSteps ?? [],
    businessDispatchedCount: 0,
    programDispatchedCount: 0,
    unknownBusinessResults: 0,
    inFlightBusinessAtStop: false,
    postStopIntentDispatches: 0,
    replayCount: 0,
    busyRefused: BUSY_SET.has(code),
    guardDisarmed: extra.guardDisarmed ?? true,
    disarmError: extra.disarmError ?? null,
    guardHookCoverageOk: extra.guardHookCoverageOk ?? true,
    steps: extra.steps ?? [],
    pipelineToolResults: extra.pipelineToolResults ?? [],
    businessCallIds: [],
    nativeGuardEvents: [],
    nativeGuard: null,
    foreground: extra.foreground ?? { baselineForegroundRoot: null, foregroundChangedSeen: false, source: 'not-executed' },
    cleanup: extra.cleanup ?? [],
    recovery: { autoResume: false, conditionsZh: [...RECOVERY_BASE_ZH] },
    provenance: extra.provenance,
    summaryZh: extra.summaryZh ?? (code + '：业务动作零确认派发'),
  }
}

function parseMarkerLine(result, prefix) {
  const logs = result && !result.isError && result.value && Array.isArray(result.value.logs) ? result.value.logs : []
  for (let i = logs.length - 1; i >= 0; i--) {
    const text = String(logs[i]).replace(/\r?\n$/, '')
    if (text.startsWith(prefix)) {
      try { return JSON.parse(text.slice(prefix.length)) } catch { return null }
    }
  }
  return null
}

function codeOfError(err) {
  const raw = err && typeof err.code === 'string' && KNOWN_SET.has(err.code) ? err.code : null
  return raw || extractErrorCode(err?.message ?? String(err))
}

export function installFastControlGuard(ctx, options = {}) {
  const enabled = options.enabled === true
  const provenance = Object.freeze({
    kind: options.provenanceKind === 'isolated-vm-candidate' ? 'isolated-vm-candidate' :
      options.provenanceKind === 'offline-real-component' ? 'offline-real-component' : 'offline-contract',
    transportLabel: String(options.transportLabel ?? 'unlabeled'),
    realDesktopTested: false,
    realModelTested: false,
    realHumanInterventionTested: false,
  })

  if (!enabled) {
    return Object.freeze({
      runTwoStep: async input => ({
        ...refusal('FAST_GUARD_DISABLED', 'not-executed', {
          provenance,
          taskId: typeof input?.taskId === 'string' ? input.taskId : null,
          windowId: input?.windowId != null ? String(input.windowId) : null,
          appHandle: input?.appHandle ?? null,
          summaryZh: '快速批内让权仅离线 harness 可显式构造；未启用时拒绝执行',
        }),
      }),
      enabled: false,
      activeTaskCount: () => 0,
    })
  }

  const active = new Map()
  // The launching host fixes this once, never from task data. No retry on another registry.
  const programTool = options.dedicatedCua === true ? 'cua_run_code' : 'run_code'
  const tools = typeof ctx.get === 'function' ? ctx.get('tools') : ctx.tools
  if (!tools || typeof tools.execute !== 'function') throw new Error('离线 installFastControlGuard 需要宿主 tools 服务')
  const inFlightDrainMs = Number.isInteger(options.inFlightDrainMs) && options.inFlightDrainMs >= 0 ? Math.min(5000, options.inFlightDrainMs) : 1000

  const taskFor = exec => {
    const t = active.get(String(exec?.rootCallId ?? exec?.callId))
    return t && exec.agent === t.agent && exec.name === 'cua' ? t : null
  }
  const denyDecision = reason => ({
    kind: 'deny',
    reason,
    info: { name: 'FastControlGuard', code: 'BATCH_GUARD_STOPPED' },
  })

  const disposers = []
  const preHookInstalled = typeof ctx.on === 'function'
  const resultHookInstalled = typeof ctx.on === 'function'

  if (typeof tools?.guard === 'function') {
    disposers.push(tools.guard(exec => {
      const t = taskFor(exec)
      if (!t) return undefined
      const method = exec.arguments?.method
      const params = exec.arguments?.params ?? {}
      if (isReleaseAction(method, params.direction) || READ_SET.has(method)) return undefined
      if (!isTaskBusinessMethod(method)) {
        t.abort('FORBIDDEN_METHOD_IN_BATCH', 'source-unknown', 'unknown')
        return { reason: 'BATCH_GUARD_STOPPED: FORBIDDEN_METHOD_IN_BATCH', info: { name: 'FastControlGuard', code: 'BATCH_GUARD_STOPPED' } }
      }
      if (params.appHandle !== t.appHandle || String(params.windowId) !== t.windowId) {
        t.abort('TARGET_MISMATCH', 'window-changed', 'unknown')
        return { reason: 'BATCH_GUARD_STOPPED: TARGET_MISMATCH', info: { name: 'FastControlGuard', code: 'BATCH_GUARD_STOPPED' } }
      }
      if (t.localStop) return { reason: 'BATCH_GUARD_STOPPED: ' + t.localStop.reason, info: { name: 'FastControlGuard', code: 'BATCH_GUARD_STOPPED' } }
      if (t.taskAbort.signal.aborted) {
        const reason = t.cancelledByCaller ? 'task-cancelled' : 'task-aborted'
        if (t.cancelledByCaller) t.abort(reason, 'cancelled', 'user')
        return { reason: 'BATCH_GUARD_STOPPED: ' + reason, info: { name: 'FastControlGuard', code: 'BATCH_GUARD_STOPPED' } }
      }
      if (Date.now() >= t.deadlineAt) {
        t.abort('TASK_DEADLINE_EXCEEDED', 'deadline', 'clock')
        return { reason: 'BATCH_GUARD_STOPPED: TASK_DEADLINE_EXCEEDED', info: { name: 'FastControlGuard', code: 'BATCH_GUARD_STOPPED' } }
      }
      return undefined
    }))
  }

  if (preHookInstalled) {
    disposers.push(ctx.on('tools/pre-execute', async (exec, next) => {
      const t = taskFor(exec)
      if (!t) {
        // Dedicated candidate: a lost rootCallId or an ordinary program must never bypass this gate.
        if (options.beforeCandidateWrite && exec.name === 'cua' && !['getCapabilities', 'listApps', 'getApp', 'listWindows', 'getState', 'screenshot'].includes(exec.arguments?.method))
          return denyDecision('BATCH_GUARD_STOPPED: UNBOUND_CANDIDATE_CALL')
        return next()
      }
      const method = exec.arguments?.method
      const params = exec.arguments?.params ?? {}
      if (t.preExecute.length < 256) {
        t.preExecute.push({
          callId: exec.callId != null ? String(exec.callId) : null,
          method,
          windowId: params.windowId != null ? String(params.windowId) : null,
          seq: ++t.preSeq,
          atMs: Date.now(),
        })
      }
      if (options.beforeCandidateWrite && method !== 'getState' && method !== 'setValue') {
        t.abort('FORBIDDEN_METHOD_IN_BATCH', 'source-unknown', 'unknown')
        return denyDecision('BATCH_GUARD_STOPPED: FORBIDDEN_METHOD_IN_BATCH')
      }
      const businessOrAction = !isReleaseAction(method, params.direction) && !READ_SET.has(method)
      if (!businessOrAction) return next()
      if (!isTaskBusinessMethod(method)) {
        t.abort('FORBIDDEN_METHOD_IN_BATCH', 'source-unknown', 'unknown')
        return denyDecision('BATCH_GUARD_STOPPED: FORBIDDEN_METHOD_IN_BATCH')
      }
      if (params.appHandle !== t.appHandle || String(params.windowId) !== t.windowId) {
        t.abort('TARGET_MISMATCH', 'window-changed', 'unknown')
        return denyDecision('BATCH_GUARD_STOPPED: TARGET_MISMATCH')
      }
      if (t.localStop) return denyDecision('BATCH_GUARD_STOPPED: ' + t.localStop.reason)
      if (t.taskAbort.signal.aborted) {
        const reason = t.cancelledByCaller ? 'task-cancelled' : 'task-aborted'
        if (t.cancelledByCaller && !t.localStop) t.abort(reason, 'cancelled', 'user')
        return denyDecision('BATCH_GUARD_STOPPED: ' + reason)
      }
      if (Date.now() >= t.deadlineAt) {
        t.abort('TASK_DEADLINE_EXCEEDED', 'deadline', 'clock')
        return denyDecision('BATCH_GUARD_STOPPED: TASK_DEADLINE_EXCEEDED')
      }

      const bridge = t.bridge
      let st = null
      try {
        st = await bridge.status({ guardId: t.guardId, signal: AbortSignal.timeout(2_000) })
      } catch (err) {
        const code = err && typeof err.code === 'string' && err.code ? err.code : 'GUARD_STATUS_UNAVAILABLE'
        const cat = ['NATIVE_CLOSED', 'NATIVE_EOF', 'NATIVE_EXITED', 'NATIVE_IO'].includes(code) ? 'disconnected' : categoryForStopReason(code) === 'source-unknown' ? 'monitor-expired' : categoryForStopReason(code)
        t.abort(code, cat, 'system')
        return denyDecision('BATCH_GUARD_STOPPED: ' + code)
      }

      // await 之后先重查取消/本地停发/本地时限，再严格核对租约身份与 active 状态（回收/错位快照不放行）。
      if (t.localStop || t.taskAbort.signal.aborted || Date.now() >= t.deadlineAt) {
        const reason = t.localStop?.reason ?? (t.cancelledByCaller ? 'task-cancelled' : t.taskAbort.signal.aborted ? 'task-aborted' : 'TASK_DEADLINE_EXCEEDED')
        if (!t.localStop) t.abort(reason, reason === 'TASK_DEADLINE_EXCEEDED' ? 'deadline' : 'cancelled', t.cancelledByCaller ? 'user' : null)
        return denyDecision('BATCH_GUARD_STOPPED: ' + reason)
      }
      if (!st || st.stopped === true || st.active !== true) {
        const reason = st?.stopReason ?? (st ? 'GUARD_STATUS_INVALID' : 'GUARD_NOT_FOUND')
        t.abort(reason, st?.stopCategory ?? categoryForStopReason(reason), st?.actorKind ?? 'unknown')
        return denyDecision('BATCH_GUARD_STOPPED: ' + reason)
      }
      if (st.guardId !== t.guardId || st.appHandle !== t.appHandle || String(st.windowId) !== t.windowId) {
        const reason = st.guardId !== t.guardId ? 'GUARD_LEASE_MISMATCH' : 'GUARD_BINDING_MISMATCH'
        t.abort(reason, 'window-changed', 'unknown')
        return denyDecision('BATCH_GUARD_STOPPED: ' + reason)
      }
      if (options.beforeCandidateWrite) {
        try {
          await options.beforeCandidateWrite({ exec, params, status: st, index: t.checkedWrites ?? 0 })
          t.checkedWrites = (t.checkedWrites ?? 0) + 1
        } catch {
          t.abort('CANDIDATE_EVIDENCE_MISMATCH', 'source-unknown', 'unknown')
          return denyDecision('BATCH_GUARD_STOPPED: CANDIDATE_EVIDENCE_MISMATCH')
        }
        if (t.taskAbort.signal.aborted || Date.now() >= t.deadlineAt) return denyDecision('BATCH_GUARD_STOPPED: CANDIDATE_EXPIRED')
      }
      return next()
    }))
  }

  if (resultHookInstalled) {
    disposers.push(ctx.on('tools/result', (exec, result) => {
      const t = taskFor(exec)
      if (!t) return
      const args = exec.arguments ?? {}
      if (t.toolResults.length >= 256) return
      const isError = Boolean(result?.isError)
      const cf = isError ? classifyToolFailure({ message: result?.error?.message, code: result?.error?.info?.code }) : null
      t.toolResults.push({
        callId: exec.callId != null ? String(exec.callId) : null,
        method: args.method ?? null,
        windowId: args.params?.windowId != null ? String(args.params.windowId) : null,
        seq: ++t.resSeq,
        atMs: Date.now(),
        isError,
        errorCode: isError ? cf.code : null,
        errorDetail: isError ? cf.detail : null,
        dispatched: isError
          ? cf.dispatched
          : (result?.value && typeof result.value === 'object' && typeof result.value.dispatched === 'boolean' ? result.value.dispatched : null),
        foregroundChanged: !isError && result?.value && typeof result.value === 'object' && typeof result.value.foregroundChanged === 'boolean'
          ? result.value.foregroundChanged : null,
      })
    }))
  }

  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => {
      for (const d of disposers.splice(0)) { try { d?.() } catch {} }
      for (const t of active.values()) t.abort('plugin-disposed', 'cancelled', 'control')
      active.clear()
    }, 'fast-control.guard')
  }

  async function runTwoStep(input) {
    const v = validateTaskInput(input)
    if (!v.ok) return { ...refusal(v.code, 'not-executed', { provenance, taskId: input?.taskId, windowId: input?.windowId, appHandle: input?.appHandle }), summaryZh: v.message }
    const spec = v.value
    const agent = input.agent
    const bindExtra = { provenance, taskId: spec.taskId, windowId: spec.windowId, appHandle: spec.appHandle }
    if (!agent || typeof agent !== 'object' || !agent.ctx) {
      return { ...refusal('AGENT_REQUIRED', 'not-executed', bindExtra), summaryZh: '必须传入真实原 Agent 实例，不能仅凭句柄或自报' }
    }
    const agentsSvc = typeof ctx.get === 'function' ? ctx.get('agents') : undefined
    if (agentsSvc && typeof agentsSvc.list === 'function' && !agentsSvc.list().includes(agent)) {
      return { ...refusal('AGENT_NOT_REGISTERED', 'not-executed', bindExtra), summaryZh: '目标 agent 不在宿主 agents 注册表中' }
    }
    const bridge = options.nativeBridge
    if (!bridge || !['arm', 'status', 'disarm'].every(k => typeof bridge[k] === 'function')) {
      return { ...refusal('GUARD_BRIDGE_UNAVAILABLE', 'not-executed', bindExtra), summaryZh: '缺少原生批内守卫桥接，拒绝无守卫降级执行' }
    }

    const taskAbort = new AbortController()
    const t = {
      agent, bridge, appHandle: spec.appHandle, windowId: spec.windowId, guardId: null,
      deadlineAt: Date.now() + spec.deadlineMs,
      taskAbort, cancelledByCaller: false, localStop: null,
      preSeq: 0, resSeq: 0, preExecute: [], toolResults: [],
      abort(reason, category, actorKind) {
        if (!t.localStop) {
          t.localStop = { reason, category: category || categoryForStopReason(reason), actorKind: actorKind ?? null, atWallMs: Date.now(), preSeq: t.preSeq }
        }
        if (!taskAbort.signal.aborted) {
          try { taskAbort.abort(new Error(reason)) } catch {}
        }
      },
    }
    const onExternalAbort = () => {
      if (!t.cancelledByCaller) t.cancelledByCaller = true
      t.abort('task-cancelled', 'cancelled', 'user')
    }
    const cleanupSignal = () => { if (input.signal) input.signal.removeEventListener('abort', onExternalAbort) }
    if (input.signal) {
      if (input.signal.aborted) onExternalAbort()
      else input.signal.addEventListener('abort', onExternalAbort, { once: true })
    }
    if (t.cancelledByCaller) {
      cleanupSignal()
      return { ...refusal('task-cancelled', 'cancelled', { ...bindExtra, stopCategory: 'cancelled', actorKind: 'user' }), summaryZh: '任务开始前已取消' }
    }

    let preBatch
    try {
      preBatch = await tools.execute({
        calls: [{
          id: 'guard05-pre-' + randomUUID(),
          name: programTool,
          arguments: JSON.stringify({ code: buildPreflightProgram({ appHandle: spec.appHandle, windowId: spec.windowId }), description: '核对快速任务目标窗口授权与当前观察' }),
        }],
        agent,
        signal: taskAbort.signal,
      })
    } catch (err) {
      cleanupSignal()
      const code = t.cancelledByCaller ? 'task-cancelled' : codeOfError(err)
      return { ...refusal(code, t.cancelledByCaller ? 'cancelled' : 'not-executed', { ...bindExtra, stopCategory: t.cancelledByCaller ? 'cancelled' : categoryForStopReason(code) }), summaryZh: '预检调用失败，未执行任何业务动作: ' + code }
    }
    const preRes = preBatch?.results?.[0]?.result
    if (!preRes || preRes.isError || t.cancelledByCaller) {
      cleanupSignal()
      const code = t.cancelledByCaller ? 'task-cancelled' : (preRes?.error?.info?.code && KNOWN_SET.has(preRes.error.info.code) ? preRes.error.info.code : extractErrorCode(preRes?.error?.message ?? 'PREFLIGHT_FAILED'))
      const stopCategory = t.cancelledByCaller ? 'cancelled' : categoryForStopReason(code)
      const outcome = t.cancelledByCaller ? 'cancelled' : (stopCategory === 'revoked' ? 'not-executed' : 'not-executed')
      return { ...refusal(code, outcome, { ...bindExtra, stopCategory }), summaryZh: '预检授权/窗口读取未通过，业务动作零派发: ' + code }
    }
    const pre = parseMarkerLine(preRes, PROGRAM_MARKERS.preflight)
    if (!pre || !pre.listed || !pre.stateOk) {
      cleanupSignal()
      const code = pre?.errorCode || 'PREFLIGHT_FAILED'
      return { ...refusal(code, 'not-executed', { ...bindExtra, stopCategory: code === 'OBSERVATION_MISMATCH' ? 'window-changed' : null }), summaryZh: '预检未确认目标窗口绑定: ' + code }
    }

    let armed
    try {
      armed = await bridge.arm({ appHandle: spec.appHandle, windowId: spec.windowId, snapshotId: pre.snapshotId, durationMs: spec.guardDurationMs, signal: AbortSignal.timeout(5_000) })
    } catch (err) {
      cleanupSignal()
      const code = err?.code || extractErrorCode(err?.message ?? err)
      return { ...refusal(code, t.cancelledByCaller ? 'cancelled' : 'not-executed', { ...bindExtra, stopCategory: t.cancelledByCaller ? 'cancelled' : code === 'SESSION_LOCKED' ? 'session-locked' : null }), summaryZh: '原生守卫无法绑定授权目标，拒绝执行: ' + code }
    }
    if (t.cancelledByCaller) {
      if (armed?.guardId) { try { await bridge.disarm({ guardId: armed.guardId, signal: AbortSignal.timeout(5_000) }) } catch {} }
      cleanupSignal()
      return { ...refusal('task-cancelled', 'cancelled', { ...bindExtra, stopCategory: 'cancelled', actorKind: 'user' }), summaryZh: '绑定期间任务取消，租约已撤回' }
    }
    if (!armed || !armed.guardId || armed.windowId !== spec.windowId || armed.appHandle !== spec.appHandle || armed.active !== true || armed.stopped) {
      if (armed?.guardId) { try { await bridge.disarm({ guardId: armed.guardId, signal: AbortSignal.timeout(5_000) }) } catch {} }
      cleanupSignal()
      return { ...refusal('GUARD_BINDING_MISMATCH', 'not-executed', { ...bindExtra, stopCategory: 'window-changed' }), summaryZh: '原生守卫租约返回绑定不一致，已撤回租约并拒绝执行' }
    }
    t.guardId = armed.guardId

    const outerCallId = 'guard05-main-' + randomUUID()
    active.set(outerCallId, t)
    let batch = null, outerError = null
    try {
      batch = await tools.execute({
        calls: [{
          id: outerCallId,
          name: programTool,
          arguments: JSON.stringify({ code: buildTwoStepProgram(spec), description: '受保护批内最短两步路径' }),
        }],
        agent,
        signal: taskAbort.signal,
      })
    } catch (err) {
      outerError = err
    }

    // 在撤租约前给仍在途的业务子调用一个有界落账窗口（仍在 active 守卫作用域内），避免在在途保护仍需要时提前解除。
    try {
      const drainDeadline = Date.now() + inFlightDrainMs
      while (inFlightDrainMs > 0 && Date.now() < drainDeadline) {
        const bPreIds = t.preExecute.filter(e => isTaskBusinessMethod(e.method)).map(e => e.callId)
        const resSet = new Set(t.toolResults.filter(r => isTaskBusinessMethod(r.method)).map(r => r.callId))
        if (bPreIds.every(id => id !== null && resSet.has(id))) break
        await sleep(20)
      }

      var nativeFinal = null, disarmError = null, disarmed = false
      try {
        const d = await bridge.disarm({ guardId: t.guardId, signal: AbortSignal.timeout(5_000) })
        // 与 pre-execute status 同样严核完整绑定身份 guardId/appHandle/windowId；错绑定或缺字段一律不信任其 stopReason/stops/events。
        const identityOk = d && d.guardId === t.guardId && d.appHandle === t.appHandle && d.windowId !== undefined && d.windowId !== null && String(d.windowId) === String(t.windowId)
        if (identityOk && d.removed !== false && d.active === false && typeof d.stopped === 'boolean') {
          nativeFinal = d; disarmed = true
        } else {
          disarmError = d && !identityOk ? 'GUARD_LEASE_MISMATCH' : (d && d.removed === false ? 'GUARD_DISARM_NOT_REMOVED' : 'GUARD_DISARM_UNCONFIRMED')
        }
      } catch (err) {
        disarmError = shortErrorCode(err, 'GUARD_DISARM_UNCONFIRMED')
      }
      if (!disarmed && typeof bridge.cancel === 'function') {
        try {
          // 兜底 cancel 仅作租约清退安全网，不把清退原因冒充本任务停因。
          await bridge.cancel({ guardId: t.guardId, reason: 'task-cleanup', category: 'cancelled', signal: AbortSignal.timeout(3_000) })
        } catch (err) { if (!disarmError) disarmError = shortErrorCode(err, 'GUARD_DISARM_UNCONFIRMED') }
      }
    } finally {
      active.delete(outerCallId)
      cleanupSignal()
    }

    const mainRes = batch?.results?.[0]?.result
    const program = mainRes && !mainRes.isError ? parseMarkerLine(mainRes, PROGRAM_MARKERS.main) : null
    const steps = Array.isArray(program?.steps) ? program.steps : []
    const allAttempts = steps.flatMap(s => Array.isArray(s.attempts) ? s.attempts : [])
    const programDispatchedCount = allAttempts.filter(a => a.dispatched === true).length

    const bPre = t.preExecute.filter(e => isTaskBusinessMethod(e.method))
    const bRes = t.toolResults.filter(r => isTaskBusinessMethod(r.method))
    const preIds = bPre.map(x => x.callId)
    const resIds = bRes.map(x => x.callId)
    const unique = arr => arr.every(id => typeof id === 'string' && id.length > 0) && new Set(arr).size === arr.length
    const resById = new Map(resIds.map((id, i) => [id, bRes[i]]))
    const preSet = new Set(preIds)

    const toolAttempts = allAttempts.filter(a => a.preDispatchRefused !== true)
    let guardHookCoverageOk = resultHookInstalled && bRes.length > 0 ? unique(resIds) : (bRes.length === 0 && toolAttempts.length === 0 && bPre.length === 0)
    if (preHookInstalled) {
      guardHookCoverageOk = guardHookCoverageOk && unique(preIds) && bPre.length === bRes.length
        && preIds.every(id => resById.has(id))
    }
    guardHookCoverageOk = guardHookCoverageOk && bPre.length === toolAttempts.length
      && bPre.every((p, i) => toolAttempts[i].method === p.method && resById.get(p.callId)?.method === p.method)

    let unknownBusinessResults = 0, unresultedCount = 0, conflictCount = 0
    const countedIds = new Set()
    const toolAttemptsForMap = allAttempts.filter(a => a.preDispatchRefused !== true)
    bPre.forEach((p, i) => {
      const r = resById.get(p.callId)
      const att = bPre.length === toolAttemptsForMap.length ? toolAttemptsForMap[i] : undefined
      countedIds.add(p.callId)
      if (!r) { unresultedCount++; unknownBusinessResults++; return }
      if (r.dispatched === false) {
        if (att && att.dispatched === true) { conflictCount++; unknownBusinessResults++ }
        return
      }
      if (r.dispatched === true) {
        if (att && att.dispatched === false) { conflictCount++; unknownBusinessResults++ }
        return
      }
      unknownBusinessResults++
    })
    for (const r of bRes) if (!countedIds.has(r.callId)) unknownBusinessResults++
    if (bPre.length === 0) unknownBusinessResults = Math.max(unknownBusinessResults, allAttempts.filter(a => a.dispatched !== true && a.dispatched !== false).length)

    const businessDispatchedCount = bRes.filter(r => !r.isError && r.dispatched === true).length
    const inFlightBusinessAtStop = unresultedCount > 0

    const completedSteps = []
    for (const s of steps) {
      if (s.verified && s.lastVerifiedStepCandidate) completedSteps.push(s.step)
      else break
    }
    const lastVerifiedStep = completedSteps.length ? completedSteps[completedSteps.length - 1] : 0

    const notExecutedSteps = !program ? (unknownBusinessResults === 0 && businessDispatchedCount === 0 ? [1, 2] : [])
      : steps.filter(s => {
        if (s.verified && s.lastVerifiedStepCandidate) return false
        if (!guardHookCoverageOk || unknownBusinessResults > 0) return false
        if (s.attempts.length === 0) return s.skippedBeforeDispatch === true
        return s.attempts.every(a => a.dispatched === false)
      }).map(s => s.step)

    const unknownOutcomeSteps = steps.filter(s => {
      if (s.verified && s.lastVerifiedStepCandidate) return false
      if (s.attempts.some(a => a.dispatched !== true && a.dispatched !== false)) return true
      return unknownBusinessResults > 0 && !notExecutedSteps.includes(s.step)
    }).map(s => s.step)

    const outerCode = mainRes?.isError ? (mainRes.error?.info?.code && KNOWN_SET.has(mainRes.error.info.code) ? mainRes.error.info.code : extractErrorCode(mainRes.error?.message)) : (outerError ? codeOfError(outerError) : null)
    const unrecoveredErr = steps.filter(s => !(s.verified && s.lastVerifiedStepCandidate)).flatMap(s => (s.attempts || []).filter(a => a.errorCode)).at(-1)?.errorCode
    const errCode = (program?.stopReason && program.stopReason !== 'not-dispatched' ? program.stopReason : null) || unrecoveredErr || outerCode || program?.stopReason || null

    let stopReason = null, stopCategory = null, actorKind = null
    const nfUsableStop = nativeFinal && nativeFinal.stopped && nativeFinal.stopReason && nativeFinal.stopReason !== 'task-cleanup'
    if (nfUsableStop) {
      stopReason = nativeFinal.stopReason
      stopCategory = nativeFinal.stopCategory || categoryForStopReason(stopReason)
      actorKind = nativeFinal.actorKind ?? null
    } else if (t.localStop) {
      stopReason = t.localStop.reason
      stopCategory = t.localStop.category || categoryForStopReason(stopReason)
      actorKind = t.localStop.actorKind ?? null
    } else if (errCode) {
      stopReason = errCode === 'DISPATCHED_UNKNOWN' ? 'dispatched-unknown' : errCode
      stopCategory = categoryForStopReason(errCode)
      if (stopCategory === 'busy') actorKind = 'system-busy'
      else if (stopCategory === 'revoked') actorKind = 'user-permission'
      else if (stopCategory === 'cancelled' && (t.cancelledByCaller || errCode === 'task-cancelled')) { stopReason = 'task-cancelled'; stopCategory = 'cancelled'; actorKind = 'user' }
      if (errCode === 'ABORTED_BEFORE_DISPATCH') { stopReason = 'ABORTED_BEFORE_DISPATCH'; stopCategory = t.cancelledByCaller ? 'cancelled' : 'source-unknown' }
    }

    const busyRefused = BUSY_SET.has(stopReason) || stopCategory === 'busy'
    const summaryInput = {
      stopReason, stopCategory, busyRefused,
      inFlightBusinessAtStop, unknownBusinessResults, businessDispatchedCount,
      completedCount: completedSteps.length,
    }
    let outcome = resolveTerminalState(summaryInput).outcome
    if (outcome === 'verified-completed' && !(disarmed && completedSteps.length === 2 && !stopReason && businessDispatchedCount === 2 && programDispatchedCount === 2 && unknownBusinessResults === 0 && !inFlightBusinessAtStop && conflictCount === 0 && guardHookCoverageOk)) {
      outcome = (unknownBusinessResults > 0 || inFlightBusinessAtStop) ? 'dispatched-unknown' : 'needs-confirmation'
    }
    if (!disarmed) {
      if (!stopReason || stopReason === 'incomplete-unverified') { stopReason = disarmError || 'GUARD_DISARM_UNCONFIRMED'; stopCategory = 'source-unknown' }
      if (outcome === 'verified-completed') outcome = (unknownBusinessResults > 0 || inFlightBusinessAtStop) ? 'dispatched-unknown' : 'needs-confirmation'
    }
    if (!stopReason && outcome !== 'verified-completed') stopReason = completedSteps.length > 0 ? 'incomplete-unverified' : 'no-verified-step'

    // 同钟域/序号判停后派发：绝不拿 Unix intentAt 与 native tick64/atMs 混比。
    const nativeEvents = Array.isArray(nativeFinal?.events) ? nativeFinal.events : []
    const stopEv = nativeEvents.find(e => e.kind === 'stop')
    const nativePostStop = stopEv ? nativeEvents.filter(e => e.kind === 'self-dispatch' && Number(e.seq) > Number(stopEv.seq)).length : 0
    const hostPostStop = t.localStop ? bPre.filter(e => Number(e.seq) > Number(t.localStop.preSeq)).length : 0
    const postStopIntentDispatches = Math.max(nativePostStop, hostPostStop)
    if (postStopIntentDispatches > 0 && outcome === 'verified-completed') outcome = 'needs-confirmation'

    const cleanup = []
    if (!disarmed) cleanup.push({ kind: 'guard-disarm', attempted: true, ok: false, businessContinuation: false, errorCode: disarmError || 'GUARD_DISARM_UNCONFIRMED' })
    if (stopCategory || outcome !== 'verified-completed') cleanup.push({
      kind: 'releaseInputs', attempted: false, ok: null, businessContinuation: false, reason: RELEASE_NOTE_ZH,
    })

    const fgChangedSeen = allAttempts.some(a => a.foregroundChanged === true) || t.toolResults.some(r => r.foregroundChanged === true)
    const summaryZh = '终态：' + (OUTCOME_LABELS[outcome] ?? outcome) + '；停因：' + String(stopReason) + '；已完成核实步骤：' + lastVerifiedStep + '；已确认业务派发计数：' + businessDispatchedCount + '；未知业务结果：' + unknownBusinessResults + '；原生租约已解除：' + (disarmed ? '是' : '否')

    return {
      taskId: spec.taskId,
      windowId: spec.windowId,
      appHandle: spec.appHandle,
      outcome,
      outcomeLabel: OUTCOME_LABELS[outcome] ?? outcome,
      stopReason,
      stopCategory,
      actorKind,
      lastVerifiedStep,
      completedSteps,
      notExecutedSteps,
      unknownOutcomeSteps,
      businessDispatchedCount,
      programDispatchedCount,
      hostBusinessToolCalls: pipelineBusinessCount(t),
      businessCallIds: preIds,
      unknownBusinessResults,
      inFlightBusinessAtStop,
      reconciliationConflicts: conflictCount,
      postStopIntentDispatches,
      replayCount: 0,
      busyRefused,
      guardDisarmed: disarmed,
      cleanupConfirmed: disarmed,
      disarmError,
      guardHookCoverageOk,
      steps,
      wait: program?.wait ?? null,
      treeReads: Array.isArray(program?.treeReads) ? program.treeReads : [],
      pipelineToolResults: t.toolResults,
      nativeGuard: nativeFinal ? {
        guardId: nativeFinal.guardId, windowId: nativeFinal.windowId, appHandle: nativeFinal.appHandle,
        stopped: nativeFinal.stopped, stopReason: nativeFinal.stopReason, stopCategory: nativeFinal.stopCategory, actorKind: nativeFinal.actorKind,
      } : null,
      nativeGuardEvents: nativeEvents,
      foreground: {
        baselineForegroundRoot: armed.baselineForegroundRoot ?? null,
        foregroundChangedSeen: fgChangedSeen,
        actionRepliesWithUnknownForeground: allAttempts.filter(a => a.dispatched === true && a.foregroundChanged === null).length,
        verificationNote: '原生 BatchGuard 在每次业务 Perform 前核对前台根窗口等于基线；动作回执 foregroundChanged 单列，不拿 null 冒充未变化',
      },
      cleanup,
      recovery: { autoResume: false, conditionsZh: [...RECOVERY_BASE_ZH] },
      provenance,
      summaryZh,
    }
  }

  const service = Object.freeze({
    runTwoStep,
    get enabled() { return enabled },
    activeTaskCount() { return active.size },
  })
  return service
}

function pipelineBusinessCount(t) { return t.toolResults.filter(r => BUSINESS_ALLOWED_METHODS.includes(r.method)).length }

function shortErrorCode(err, fallback) {
  if (err && typeof err.code === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(err.code)) return err.code
  const extracted = extractErrorCode(err?.message)
  return extracted && extracted !== 'UNKNOWN_ERROR' ? extracted : fallback
}
