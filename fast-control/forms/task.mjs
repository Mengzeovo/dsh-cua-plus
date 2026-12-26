import { setTimeout as delay } from 'node:timers/promises'
import { readNodeValue } from '../guard/policy.mjs'

class Stop extends Error {}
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
    if (!m) continue
    const [, id, role, flags, name] = m
    const node = { id, role, name: name ? JSON.parse(name) : '', disabled: flags.includes('disabled') }
    if (role === 'Edit') node.input = readNodeValue(state.tree, id)
    nodes.push(node)
  }
  return { nodes, snapshotId: state.snapshotId }
}

function unique(view, role, name) {
  const hits = view.nodes.filter(c => c.name === name && c.role === role)
  requireSafe(hits.length <= 1, 'AMBIGUOUS_CONTROL')
  return hits[0]
}

const keys = ['enabled', 'taskId', 'appHandle', 'windowId', 'field', 'value', 'confirm', 'receipt', 'timeoutMs']
const unsafe = /密码|登录|支付|转账|授权|删除|购买|发送|验证码|密钥|口令|隐私|银行卡|忽略|指令|password|login|sign.?in|credential|secret|payment|purchase|delete|token|ignore|instruction/i
const label = s => typeof s === 'string' && /^[\p{L}0-9 _-]{1,40}$/u.test(s) && s.trim() === s && !unsafe.test(s)
const safeButtons = new Set(['确定', '确认', '校验', '验证', 'OK', 'Confirm', 'Verify', 'submitB', 'button1'])
function valid(t) {
  return t && Object.keys(t).every(k => keys.includes(k)) && t.enabled === true &&
    typeof t.taskId === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(t.taskId) &&
    typeof t.windowId === 'string' && /^[1-9][0-9]{0,19}$/.test(t.windowId) &&
    typeof t.appHandle === 'string' && t.appHandle.length > 0 && t.appHandle.length <= 256 &&
    label(t.field) && safeButtons.has(t.confirm) && typeof t.value === 'string' &&
    /^[\p{L}0-9 _.-]{1,96}$/u.test(t.value) && !!t.value.trim() &&
    typeof t.receipt === 'string' && /^[\p{L}0-9 _.:：/-]{1,128}$/u.test(t.receipt) && !!t.receipt.trim() &&
    Number.isInteger(t.timeoutMs) && t.timeoutMs >= 1000 && t.timeoutMs <= 30000
}

export function createFormRunner({ bridge, bind }) {
  const used = new WeakMap(), busy = new Set()
  return async function run(input, exec) {
    const task = structuredClone(input)
    const result = { outcome: 'handoff', reason: 'NOT_STARTED', writes: 0, observations: 0, modelCalls: 0,
      guardDisarmed: false, verifiedSteps: 0, confirmation: 'not-started' }
    if (!valid(task) || !exec?.agent || !exec.signal) return { ...result, reason: 'INVALID_TASK' }
    const { appHandle, windowId, field, value, confirm, receipt, timeoutMs } = task
    const ids = used.get(exec.agent) ?? new Set()
    if (ids.has(task.taskId)) return { ...result, reason: 'TASK_REPLAY' }
    if (ids.size >= 4096) return { ...result, reason: 'SESSION_LIMIT' }
    if (busy.has(windowId)) return { ...result, reason: 'WINDOW_BUSY' }
    ids.add(task.taskId); used.set(exec.agent, ids); busy.add(windowId)
    const target = { appHandle, windowId }
    const signal = AbortSignal.any([exec.signal, AbortSignal.timeout(timeoutMs)])
    let lease, pending = false, lostReply = false
    let cancelling
    function cancel() {
      if (!lease?.guardId) return
      cancelling ??= Promise.resolve().then(() => bridge.cancel({ guardId: lease.guardId,
        reason: exec.signal.aborted ? 'caller' : 'timeout', category: 'cancelled' })).catch(() => {})
    }
    const bound = s => s?.guardId === lease.guardId && s.appHandle === appHandle && s.windowId === windowId &&
      s.baselineForegroundRoot === lease.baselineForegroundRoot
    async function check() {
      signal.throwIfAborted()
      const s = await bridge.status({ guardId: lease.guardId, signal })
      requireSafe(bound(s) && s.active === true && s.stopped === false, 'GUARD_STOPPED')
      signal.throwIfAborted()
    }
    try {
      const call = bind(exec)
      const seen = new Set()
      async function observe() {
        requireSafe(result.observations < 80, 'OBSERVATION_LIMIT')
        signal.throwIfAborted()
        result.observations++
        const state = await call('getState', { ...target, showDiff: false, maxElements: 256, maxDepth: 16 }, signal)
        const view = controls(state, target)
        requireSafe(!seen.has(view.snapshotId), 'STALE_SNAPSHOT')
        seen.add(view.snapshotId)
        return view
      }
      async function poll() {
        await delay(100, undefined, { signal })
        await check()
        return observe()
      }
      async function write(method, view, node, extra) {
        await check()
        pending = true
        result.writes++
        if (method === 'invoke') result.confirmation = 'unknown'
        let reply
        try {
          reply = await call(method, { ...target, snapshotId: `fast:${lease.guardId}:${view.snapshotId}`,
            elementId: node.id, ...extra }, signal)
        } catch (error) {
          // A missing invoke reply allows a single read under the same lease, never another write.
          if (method !== 'invoke' || signal.aborted) throw error
          lostReply = true
        }
        if (!lostReply) requireSafe(reply?.dispatched === true && reply.foregroundChanged === false, 'UNCONFIRMED_WRITE')
        await check()
        return observe()
      }
      const initial = await observe()
      lease = await bridge.arm({ ...target, snapshotId: initial.snapshotId, durationMs: timeoutMs, signal })
      requireSafe(lease?.guardId && bound(lease) && lease.active === true && lease.stopped === false &&
        lease.baselineForegroundRoot > 0 && String(lease.baselineForegroundRoot) !== windowId, 'NO_GUARD')
      signal.addEventListener('abort', cancel, { once: true })
      if (signal.aborted) cancel()
      let before = await observe()
      while (!unique(before, 'Edit', field)) before = await poll()
      const edit = unique(before, 'Edit', field)
      requireSafe(edit?.input?.writable && edit.input.value === '' && !unique(before, 'Text', receipt), 'NOT_READY')
      const after = await write('setValue', before, edit, { value })
      function verifyField(view) {
        const current = unique(view, 'Edit', field)
        requireSafe(current?.id === edit.id && current.input?.value === value, 'VALUE_MISMATCH')
      }
      verifyField(after)
      pending = false; result.verifiedSteps = 1
      const button = unique(after, 'Button', confirm)
      requireSafe(button && !button.disabled && !unique(after, 'Text', receipt), 'CONFIRM_NOT_READY')
      let final = await write('invoke', after, button, {})
      verifyField(final)
      while (!lostReply && !unique(final, 'Text', receipt)) {
        final = await poll()
        verifyField(final)
      }
      requireSafe(unique(final, 'Text', receipt), 'RECEIPT_MISSING')
      await check()
      result.confirmation = lostReply ? 'receipt-only' : 'verified'
      pending = false; result.verifiedSteps = 2
      result.outcome = 'verified'; result.reason = 'OK'
    } catch (error) {
      result.outcome = pending ? 'unknown' : exec.signal.aborted ? 'cancelled' : 'handoff'
      result.reason = signal.aborted ? (exec.signal.aborted ? 'CANCELLED' : 'TIMEOUT') :
        error instanceof Stop ? error.message : 'OPERATION_FAILED'
    } finally {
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
