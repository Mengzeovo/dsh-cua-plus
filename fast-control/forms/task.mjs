import { setTimeout as delay } from 'node:timers/promises'
import { readNodeValue } from '../guard/policy.mjs'
import { planFields } from '../sequence/index.mjs'
import { captionKey, proposedIndex, safeFormContext, unsafeCaption } from './safety.mjs'

class Stop extends Error {}
function failureCode(error) {
  if (error instanceof Stop) return error.message
  if (error?.name === 'ZodError') return 'INVALID_NATIVE_RECEIPT'
  if (error?.name === 'TypeError') return 'CONTRACT_MISMATCH'
  if (error?.message === 'FAST_CUA_UNAVAILABLE') return 'CUA_BINDING_UNAVAILABLE'
  if (typeof error?.code === 'string' && /^(?:GUARD_[A-Z_]+|NATIVE_[A-Z_]+|INVALID_ARGUMENT|UNKNOWN_METHOD|STALE_SNAPSHOT|APP_ACCESS_REQUIRED|SESSION_LOCKED|WINDOW_CHANGED|BATCH_GUARD_STOPPED|INPUT_MONITOR_UNAVAILABLE)$/.test(error.code)) return error.code
  return 'OPERATION_FAILED'
}
function requireSafe(condition, reason) { if (!condition) throw new Stop(reason) }

// Parse only the provider's line prefix. Never search help text or values for a label.
function controls(state, target) {
  requireSafe(state?.appHandle === target.appHandle && state.windowId === target.windowId &&
    state.truncated === false && state.hasUnreadableElements === false && typeof state.snapshotId === 'string' &&
    state.snapshotId && typeof state.tree === 'string' && state.tree.length > 0 &&
    state.windows?.filter(w => w.windowId === target.windowId && w.isOnScreen === true).length === 1, 'INCOMPLETE_STATE')
  const nodes = []
  for (const line of state.tree.split(/\r?\n/)) {
    const m = /^\s*- \[([0-9/-]+)\] (\w+)((?: (?:disabled|focused|(?:selected|expanded|valueWritable|selectionWritable)=\w+))*)(?: ("(?:[^"\\]|\\.)*"))?(?= |$)/.exec(line)
    if (!line.trim()) continue
    requireSafe(m, 'INCOMPLETE_STATE')
    const [, id, role, flags, name] = m
    const node = { id, role, name: name ? JSON.parse(name) : '', disabled: flags.includes('disabled') }
    // Non-empty UIA prompts are untrusted context, never matching or model input.
    node.hasPrompt = / (?:placeholder|helpText)="(?!")/.test(line.slice(m[0].length))
    // Each ID is checked for uniqueness below. Never rescan the entire tree per field.
    if (role === 'Edit') node.input = readNodeValue(line, id)
    nodes.push(node)
  }
  requireSafe(new Set(nodes.map(c => c.id)).size === nodes.length, 'UNSAFE_VIEW')
  return { nodes, snapshotId: state.snapshotId, tree: state.tree }
}

function unique(view, role, name) {
  const key = captionKey(name)
  const hits = view.nodes.filter(c => c.role === role && captionKey(c.name) === key)
  requireSafe(!hits.length || (hits.length === 1 && hits[0].name === name), 'AMBIGUOUS_CONTROL')
  return hits[0]
}

const keys = ['enabled', 'taskId', 'appHandle', 'windowId', 'field', 'value', 'extraFields', 'confirm', 'receipt', 'timeoutMs', 'route', 'fieldChoices', 'confirmChoices']
const safeButtons = new Set(['确定', '确认', '校验', '验证', 'OK', 'Confirm', 'Verify', 'submitB', 'button1'])
const safeFields = new Set(['文号', '编号', '备注', '单号', '名称', '标题', '参考号', 'Reference', 'Number', 'Notes'])
export const routes = ['huoshan/deepseek-v4.1-flash-1214', 'kimi-coding/k3.2-flash']
const pair = (a, vocabulary) => Array.isArray(a) && a.length === 2 && a[0] !== a[1] && vocabulary.has(a[0]) && vocabulary.has(a[1])
function valid(t) {
  return t && Object.keys(t).every(k => keys.includes(k)) && t.enabled === true &&
    typeof t.taskId === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(t.taskId) &&
    typeof t.windowId === 'string' && /^[1-9][0-9]{0,19}$/.test(t.windowId) &&
    typeof t.appHandle === 'string' && t.appHandle.length > 0 && t.appHandle.length <= 256 &&
    (t.route === undefined || routes.includes(t.route)) &&
    (t.fieldChoices === undefined || (safeFields.has(t.field) && pair(t.fieldChoices, safeFields))) &&
    (t.confirmChoices === undefined || pair(t.confirmChoices, safeButtons)) &&
    safeButtons.has(t.confirm) &&
    typeof t.receipt === 'string' && /^[\p{L}0-9 _.:：/-]{1,128}$/u.test(t.receipt) && !!t.receipt.trim() && !unsafeCaption(t.receipt) &&
    Number.isInteger(t.timeoutMs) && t.timeoutMs >= 1000 && t.timeoutMs <= 30000
}

export function createFormRunner({ bridge, bind, models }) {
  const used = new WeakMap(), busy = new Set()
  return async function run(input, exec) {
    const task = structuredClone(input)
    const result = { outcome: 'handoff', reason: 'NOT_STARTED', writes: 0, observations: 0, modelCalls: 0,
      guardDisarmed: false, verifiedSteps: 0, confirmation: 'not-started' }
    const fields = valid(task) && planFields(task)
    if (!fields || !exec?.agent || !exec.signal) return { ...result, reason: 'INVALID_TASK' }
    const { appHandle, windowId, field, confirm, receipt, timeoutMs } = task
    const ids = used.get(exec.agent) ?? new Set()
    if (ids.has(task.taskId)) return { ...result, reason: 'TASK_REPLAY' }
    if (ids.size >= 4096) return { ...result, reason: 'SESSION_LIMIT' }
    if (busy.has(windowId)) return { ...result, reason: 'WINDOW_BUSY' }
    ids.add(task.taskId); used.set(exec.agent, ids); busy.add(windowId)
    const target = { appHandle, windowId }
    const signal = AbortSignal.any([exec.signal, AbortSignal.timeout(timeoutMs)])
    let lease, pending = false, lostReply = false
    let cancelling, session
    function cancel() {
      if (!lease?.guardId) return
      cancelling ??= Promise.resolve().then(() => bridge.cancel({ guardId: lease.guardId,
        reason: exec.signal.aborted ? 'caller' : 'timeout', category: 'cancelled' })).catch(() => {})
    }
    const bound = s => s?.guardId === lease.guardId && s.appHandle === appHandle && s.windowId === windowId &&
      s.baselineForegroundRoot === lease.baselineForegroundRoot
    async function check() {
      signal.throwIfAborted()
      result.phase = 'check'
      const s = await bridge.status({ guardId: lease.guardId, signal })
      requireSafe(bound(s) && s.active === true && s.stopped === false, 'GUARD_STOPPED')
      const events = s.events
      requireSafe(events?.length === 1 + 3 * result.writes && events[0].kind === 'arm' &&
        events.every(e => e.windowId === windowId), 'NATIVE_EVIDENCE_MISMATCH')
      for (let i = 0; i < result.writes; i++) {
        const [bound, check, sent] = events.slice(1 + 3 * i)
        requireSafe(bound.kind === 'request-bound' && check.kind === 'write-check' && sent.kind === 'self-dispatch' &&
          check.detail === (i < fields.length ? 'before-setValue' : 'before-invoke') && [bound, check, sent].every(e => e.actorKind === 'task-self'),
          'NATIVE_EVIDENCE_MISMATCH')
      }
      signal.throwIfAborted()
      if (session) requireSafe(session.isAuthorized(), 'MODEL_REVOKED')
    }
    try {
      result.phase = 'bind'
      const call = bind(exec)
      const seen = new Set()
      let title
      async function observe() {
        requireSafe(result.observations < 80, 'OBSERVATION_LIMIT')
        signal.throwIfAborted()
        result.phase = 'observe'
        result.observations++
        const state = await call('getState', { ...target, showDiff: false, maxElements: 256, maxDepth: 16 }, signal)
        const view = controls(state, target)
        const current = state.windows.find(w => w.windowId === windowId).title
        requireSafe(typeof current === 'string' && (!seen.size || title === current), 'WINDOW_CHANGED')
        requireSafe(safeFormContext(view.nodes, state.windows, task, result.confirmation === 'not-started'), 'UNSAFE_VIEW')
        title = current
        requireSafe(!seen.has(view.snapshotId), 'STALE_SNAPSHOT')
        seen.add(view.snapshotId)
        return view
      }
      async function waitFor(view, ready) {
        if (ready(view)) return view
        // Take one early sample, then return to the original cadence. Count the
        // time spent reading that sample against the first full interval.
        const interval = 100
        const firstTick = performance.now() + interval
        for (let i = 0; ; i++) {
          let ms = interval
          if (i === 0) ms /= 2
          else if (i === 1) ms = Math.max(0, firstTick - performance.now())
          await delay(ms, undefined, { signal })
          await check()
          view = await observe()
          if (ready(view)) return view
        }
      }
      async function choose(view, role, goal, choices) {
        const exact = unique(view, role, goal)
        if (exact) return { view, node: exact }
        requireSafe(choices, 'NO_MATCH')
        const options = choices.map(name => unique(view, role, name))
        requireSafe(options.every(c => c && !c.disabled && (role !== 'Edit' || (c.input.writable && !c.input.value))), 'INVALID_CANDIDATES')
        requireSafe(task.route, 'MAIN_DECISION_REQUIRED')
        await check()
        if (!session) {
          const manager = models?.()
          const [provider, model] = task.route.split('/')
          const context = { agent: exec.agent, taskId: task.taskId, signal }
          const approval = manager?.authorizeTask({ ...context, route: { provider, model, reasoningEffort: 'low' } })
          requireSafe(approval?.ok, approval?.code === 'BAKEOFF_NOT_ADMITTED' ? 'BAKEOFF_NOT_ADMITTED' : 'MODEL_NOT_AUTHORIZED')
          session = manager.startTask({ ...context, grant: approval.grant })
        }
        requireSafe(session.isAuthorized(), 'MODEL_REVOKED')
        result.phase = 'judge'
        const response = await session.judge({ subgoal: goal, candidates: choices.map(label => ({ role, label })) }, { signal })
        const index = proposedIndex(response)
        await check()
        requireSafe(index !== null, 'MODEL_HANDOFF')
        const current = await observe()
        requireSafe(current.tree === view.tree, 'STALE_PROPOSAL')
        return { view: current, node: unique(current, role, choices[index]) }
      }
      async function write(method, view, node, extra) {
        await check()
        result.phase = method
        pending = true
        result.writes++
        if (method === 'invoke') result.confirmation = 'unknown'
        let reply
        try {
          reply = await call(method, { ...target, snapshotId: `fast:${lease.guardId}:${view.snapshotId}`,
            elementId: node.id, ...extra }, signal)
        } catch (error) {
          if (error?.dispatched === false) {
            pending = false
            if (method === 'invoke') result.confirmation = 'not-dispatched'
            throw new Stop('DISPATCH_DENIED')
          }
          // A missing invoke reply allows a single read under the same lease, never another write.
          if (method !== 'invoke' || signal.aborted) throw error
          lostReply = true
        }
        if (!lostReply) requireSafe(reply?.dispatched === true && reply.foregroundChanged === false, 'UNCONFIRMED_WRITE')
        await check()
        return observe()
      }
      const edits = []
      function readyEdit(node) {
        requireSafe(node?.input?.writable && node.input.value === '', 'NOT_READY')
        return node
      }
      // Initially absent edits may arrive later. Once seen, they must stay
      // present, writable and empty until their turn.
      function bindPendingEdits(view, from) {
        let ready = true
        for (let i = from; i < fields.length; i++) {
          const node = unique(view, 'Edit', fields[i].field)
          requireSafe(!edits[i] || edits[i].id === node?.id, 'FIELD_CHANGED')
          if (node) edits[i] = readyEdit(node)
          else if (i !== 0 || !task.fieldChoices) ready = false
        }
        return ready
      }
      const alternativeIds = []
      function bindInitialEdits(view) {
        if (fields.length === 1) return unique(view, 'Edit', field) || task.fieldChoices
        requireSafe(!unique(view, 'Text', receipt), 'NOT_READY')
        let ready = bindPendingEdits(view, 0)
        if (edits[0] || !task.fieldChoices) return ready
        // An allowed alternative is not evidence that the field has loaded.
        // Pin partial pairs while waiting, but prefer a later exact match.
        for (const [i, name] of task.fieldChoices.entries()) {
          const node = unique(view, 'Edit', name)
          requireSafe(!alternativeIds[i] || alternativeIds[i] === node?.id, 'FIELD_CHANGED')
          if (node) alternativeIds[i] = readyEdit(node).id
          else ready = false
        }
        return ready
      }
      const initial = await observe()
      if (fields.length > 1) bindInitialEdits(initial)
      result.phase = 'arm'
      lease = await bridge.arm({ ...target, snapshotId: initial.snapshotId, durationMs: timeoutMs, signal,
        ...(fields.length > 1 ? { editCount: fields.length } : {}) })
      requireSafe(lease?.guardId && bound(lease) && lease.active === true && lease.stopped === false &&
        lease.baselineForegroundRoot > 0 && String(lease.baselineForegroundRoot) !== windowId, 'NO_GUARD')
      signal.addEventListener('abort', cancel, { once: true })
      if (signal.aborted) cancel()
      const armed = await observe()
      const before = await waitFor(armed, view => {
        if (!bindInitialEdits(view)) return false
        // On a deterministic three-field form the first Button may load one
        // frame late. Only defer the armed frame, never a vanished button.
        if (view !== armed || fields.length !== 3 || task.fieldChoices || task.confirmChoices) return true
        return initial.nodes.some(n => n.role === 'Button') || view.nodes.some(n => n.role === 'Button')
      })
      // Validate the whole remaining plan before even asking about a field.
      const buttons = unique(before, 'Button', confirm) ? [confirm] : task.confirmChoices
      const planned = buttons?.map(name => unique(before, 'Button', name))
      requireSafe(planned?.every(Boolean), 'BUTTON_MISSING')
      requireSafe(!planned.some(c => c.disabled) && !unique(before, 'Text', receipt), 'NOT_READY')
      if (!buttons.includes(confirm)) requireSafe(task.route, 'MAIN_DECISION_REQUIRED')
      const selection = await choose(before, 'Edit', field, task.fieldChoices)
      let after = selection.view
      edits[0] = readyEdit(selection.node)
      function verifyFields(view, count) {
        for (let i = 0; i < count; i++) {
          const current = unique(view, 'Edit', edits[i].name)
          requireSafe(current?.id === edits[i].id && current.input?.value === fields[i].value, 'VALUE_MISMATCH')
        }
      }
      for (const [i, step] of fields.entries()) {
        after = await write('setValue', after, edits[i], { value: step.value })
        verifyFields(after, i + 1)
        pending = false; result.verifiedSteps++
        bindPendingEdits(after, i + 1)
        requireSafe(planned.every(c => c.id === unique(after, 'Button', c.name)?.id) &&
          buttons.includes(confirm) === !!unique(after, 'Button', confirm), 'BUTTON_CHANGED')
        requireSafe(!unique(after, 'Text', receipt), 'CONFIRM_NOT_READY')
      }
      const selection2 = await choose(after, 'Button', confirm, task.confirmChoices)
      const button = selection2.node
      requireSafe(button && !button.disabled, 'CONFIRM_NOT_READY')
      const reply = await write('invoke', selection2.view, button, {})
      const final = await waitFor(reply, view => {
        verifyFields(view, fields.length)
        return lostReply || unique(view, 'Text', receipt)
      })
      requireSafe(unique(final, 'Text', receipt), 'RECEIPT_MISSING')
      await check()
      result.confirmation = lostReply ? 'receipt-only' : 'verified'
      pending = false; result.verifiedSteps++
      result.phase = 'finished'; result.outcome = 'verified'; result.reason = 'OK'
    } catch (error) {
      result.outcome = pending ? 'unknown' : exec.signal.aborted ? 'cancelled' : 'handoff'
      result.reason = signal.aborted ? (exec.signal.aborted ? 'CANCELLED' : 'TIMEOUT') :
        failureCode(error)
    } finally {
      if (session) {
        try {
          const audit = session.audit()
          result.modelCalls = audit.reduce((sum, entry) => sum + entry.dedicatedRequests, 0)
          result.decisions = audit.map(entry => ({
            requests: entry.dedicatedRequests, firstTextMs: entry.firstTextMs, durationMs: entry.durationMs,
            inputTokens: entry.usage?.inputTokens ?? null, outputTokens: entry.usage?.outputTokens ?? null,
          }))
          result.route = task.route
        } catch { result.modelCalls = null }
        try { session.close() } catch { result.outcome = 'handoff'; result.reason = 'MODEL_CLEANUP_FAILED' }
      }
      signal.removeEventListener('abort', cancel)
      await cancelling
      if (lease?.guardId) {
        try {
          const end = await bridge.disarm({ guardId: lease.guardId })
          result.guardDisarmed = bound(end) && end.active === false
          if (result.outcome === 'verified' && (!result.guardDisarmed || end.stopped !== false)) {
            result.outcome = 'handoff'; result.reason = 'UNSAFE_FINAL_STATE'
          }
        } catch { result.reason = 'DISARM_FAILED'; if (!pending) result.outcome = 'handoff' }
      }
    }
    busy.delete(windowId)
    return result
  }
}
