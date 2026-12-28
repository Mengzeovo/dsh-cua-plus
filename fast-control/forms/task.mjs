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
  if (error?.message === 'FAST_CUA_READBACK_DENIED') return 'READBACK_DENIED'
  if (error?.message === 'FAST_CUA_TURN_ENDED') return 'TURN_ENDED'
  if (typeof error?.code === 'string' && /^(?:GUARD_[A-Z_]+|NATIVE_[A-Z_]+|INVALID_ARGUMENT|UNKNOWN_METHOD|STALE_SNAPSHOT|APP_ACCESS_REQUIRED|SESSION_LOCKED|WINDOW_CHANGED|BATCH_GUARD_STOPPED|INPUT_MONITOR_UNAVAILABLE)$/.test(error.code)) return error.code
  return 'OPERATION_FAILED'
}
function requireSafe(condition, reason) { if (!condition) throw new Stop(reason) }
function modelFailure(reply, fallback) {
  if (reply?.code === 'SUBSCRIPTION_UNAVAILABLE') return 'SUBSCRIPTION_UNAVAILABLE'
  if (reply?.code === 'GRANT_REVOKED') return 'MODEL_REVOKED'
  if (reply?.outcome === 'timeout') return 'MODEL_ROUTE_TIMEOUT'
  if (reply?.outcome === 'failed') return 'MODEL_REQUEST_FAILED'
  if (reply?.outcome === 'invalid-output') return 'MODEL_INVALID_OUTPUT'
  if (reply?.outcome === 'proposal' && reply.proposal?.kind === 'stop') return 'MODEL_STOP'
  if (reply?.outcome === 'refused') return 'MODEL_NOT_AUTHORIZED'
  return fallback
}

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
    const chosen = {}
    let call, lease, pending = false, lostReply = false
    let cancelling, session
    function cancel() {
      if (!lease?.guardId) return
      cancelling ??= Promise.resolve().then(() => bridge.cancel({ guardId: lease.guardId,
        reason: exec.signal.aborted ? 'caller' : 'timeout', category: 'cancelled' })).catch(() => {})
    }
    const bound = s => s?.guardId === lease.guardId && s.appHandle === appHandle && s.windowId === windowId &&
      s.baselineForegroundRoot === lease.baselineForegroundRoot
    async function check(closedReason = 'MODEL_REVOKED') {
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
      if (session) requireSafe(session.isAuthorized(), closedReason)
    }
    try {
      result.phase = 'bind'
      call = bind(exec)
      const seen = new Set()
      let title
      function prepareObservation() {
        requireSafe(result.observations < 80, 'OBSERVATION_LIMIT')
        signal.throwIfAborted()
        result.phase = 'observe'
      }
      async function observe() {
        prepareObservation()
        result.observations++
        return acceptState(await call('getState', { ...target, showDiff: false, maxElements: 256, maxDepth: 16 }, signal))
      }
      function acceptState(state) {
        const view = controls(state, target)
        const current = state.windows.find(w => w.windowId === windowId).title
        requireSafe(typeof current === 'string' && (!seen.size || title === current), 'WINDOW_CHANGED')
        requireSafe(safeFormContext(view.nodes, state.windows, task, result.confirmation === 'not-started'), 'UNSAFE_VIEW')
        title = current
        requireSafe(!seen.has(view.snapshotId), 'STALE_SNAPSHOT')
        seen.add(view.snapshotId)
        return view
      }
      const interval = 100
      async function sampleAfter(ms) {
        await delay(ms, undefined, { signal })
        await check()
        return observe()
      }
      async function waitFor(view, ready) {
        if (ready(view)) return view
        // Take one early sample, then return to the original cadence. Count the
        // time spent reading that sample against the first full interval.
        const firstTick = performance.now() + interval
        for (let i = 0; ; i++) {
          let ms = interval
          if (i === 0) ms /= 2
          else if (i === 1) ms = Math.max(0, firstTick - performance.now())
          view = await sampleAfter(ms)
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
          requireSafe(typeof manager?.authorizeTask === 'function', 'SUBSCRIPTION_UNAVAILABLE')
          const [provider, model] = task.route.split('/')
          const context = { agent: exec.agent, taskId: task.taskId, signal }
          const approval = manager.authorizeTask({ ...context, route: { provider, model, reasoningEffort: 'low' } })
          requireSafe(approval?.ok, modelFailure(approval, 'MODEL_NOT_AUTHORIZED'))
          session = manager.startTask({ ...context, grant: approval.grant })
        }
        requireSafe(session.isAuthorized(), 'MODEL_REVOKED')
        result.phase = 'judge'
        const response = await session.judge({ subgoal: goal, candidates: choices.map(label => ({ role, label })) }, { signal })
        const index = proposedIndex(response)
        // A bound session closes itself on every non-choice, including transport failure.
        const reason = index === null ? modelFailure(response, 'MODEL_HANDOFF') : undefined
        await check(reason)
        requireSafe(index !== null, reason)
        const current = await observe()
        requireSafe(current.tree === view.tree, 'STALE_PROPOSAL')
        chosen[role === 'Edit' ? 'field' : 'confirm'] = index
        return { view: current, node: unique(current, role, choices[index]) }
      }
      async function afterWrite(reply, missing = false) {
        if (!missing) requireSafe(reply?.dispatched === true && reply.foregroundChanged === false, 'UNCONFIRMED_WRITE')
        await check()
      }
      async function write(method, view, node, extra) {
        await check()
        result.phase = method
        pending = true
        result.writes++
        if (method === 'invoke') result.confirmation = 'unknown'
        const params = { ...target, snapshotId: `fast:${lease.guardId}:${view.snapshotId}`, elementId: node.id, ...extra }
        let reply, editAcknowledged = false
        try {
          // Only deterministic three-field plans were validated for shared programs.
          if (method === 'setValue' && fields.length === 3 && call.setAndRead &&
              !task.route && !task.fieldChoices && !task.confirmChoices) {
            return acceptState(await call.setAndRead(params, signal, {
              async before(ack) {
                editAcknowledged = true
                await afterWrite(ack)
                prepareObservation()
              },
              onDispatch() { result.observations++ },
            }))
          }
          reply = await call(method, params, signal)
        } catch (error) {
          // A denial from the post-edit check cannot undo an acknowledged write.
          if (!editAcknowledged && error?.dispatched === false) {
            pending = false
            if (method === 'invoke') result.confirmation = 'not-dispatched'
            throw new Stop('DISPATCH_DENIED')
          }
          // A missing invoke reply allows a single read under the same lease, never another write.
          if (method !== 'invoke' || signal.aborted || error?.message === 'FAST_CUA_TURN_ENDED') throw error
          lostReply = true
        }
        await afterWrite(reply, lostReply)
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
        const beforeTree = after.tree
        after = await write('setValue', after, edits[i], { value: step.value })
        // A fresh UIA snapshot may still show the validated empty edit. Only an
        // identical tree after proven delivery earns one more read, never a write.
        if (after.tree === beforeTree) after = await sampleAfter(interval / 2)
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
      try { call?.dispose?.() } catch {
        if (result.outcome === 'verified') { result.outcome = 'handoff'; result.reason = 'BINDING_CLEANUP_FAILED' }
      }
      if (session) {
        try {
          const audit = session.audit()
          result.decisions = audit.map(entry => ({
            requests: entry.dedicatedRequests ?? null, firstTextMs: entry.firstTextMs, durationMs: entry.durationMs,
            inputTokens: entry.usage?.inputTokens ?? null, outputTokens: entry.usage?.outputTokens ?? null,
          }))
          result.modelCalls = result.decisions.every(d => Number.isSafeInteger(d.requests) && d.requests >= 0)
            ? result.decisions.reduce((sum, d) => sum + d.requests, 0) : null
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
    if (result.outcome === 'verified' && signal.aborted) {
      // Keep the confirmed receipt: cancellation during cleanup must never suggest a replay.
      result.outcome = exec.signal.aborted ? 'cancelled' : 'handoff'
      result.reason = exec.signal.aborted ? 'CANCELLED' : 'TIMEOUT'
    }
    if (result.outcome === 'verified' && Object.keys(chosen).length) result.choices = chosen
    return result
  }
}
