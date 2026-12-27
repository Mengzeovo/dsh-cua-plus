import { isDeepStrictEqual } from 'node:util'
import { card } from './protocol.mjs'

export function register(ctx, bridge, bindCua, manager, policy) {
  ctx.tools.register({
    name: 'cua_perf_steps', description: 'Synthetic F+ comparison only',
    parameters: { type: 'object', additionalProperties: true },
    output: { schema: {}, render: (_, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    execute(task, exec) {
      const match = /^trial-([a-f0-9]{8}-([012])-[wm]-[0-9]{2}-b)$/.exec(task?.taskId)
      if (!match || !isDeepStrictEqual(task, card(Number(match[2]), match[1])) || !exec.agent || ctx.agents.get(exec.agent.id) !== exec.agent) {
        return { outcome: 'handoff', reason: 'NOT_SYNTHETIC_CARD' }
      }
      return run(task, exec, bridge, bindCua(ctx, exec), manager, policy)
    },
  })
}

function requireStep(value, code) {
  if (!value) throw Object.assign(new Error(code), { stepCode: code })
}

async function run(task, exec, bridge, call, manager, { readNodeValue, safeFormContext, proposedIndex }) {
  const { appHandle, windowId, timeoutMs, receipt } = task
  const target = { appHandle, windowId }
  const signal = AbortSignal.any([exec.signal, AbortSignal.timeout(timeoutMs)])
  const seen = new Set(), filled = [], methods = []
  const result = { outcome: 'handoff', reason: 'NOT_STARTED', observations: 0, writes: 0, verifiedSteps: 0,
    confirmation: 'not-started', guardDisarmed: false, modelCalls: 0, decisions: [] }
  let lease, title, session
  async function observe() {
    signal.throwIfAborted()
    result.observations++
    const state = await call('getState', { ...target, showDiff: false, maxElements: 256, maxDepth: 16 }, signal)
    const window = state.windows.find(w => w.windowId === windowId && w.isOnScreen === true)
    requireStep(state.appHandle === appHandle && state.windowId === windowId && window && (!seen.size || title === window.title) &&
      state.truncated === false && state.hasUnreadableElements === false && state.snapshotId && !seen.has(state.snapshotId), 'INVALID_STATE')
    title = window.title
    seen.add(state.snapshotId)
    const nodes = state.tree.split(/\r?\n/).filter(s => s.trim()).map(line => {
      const m = /^\s*- \[([0-9/-]+)\] (\w+)((?: (?:focused|valueWritable=true))*) ("(?:[^"\\]|\\.)*")/.exec(line)
      requireStep(m && !/ (helpText|placeholder)=/.test(line), 'UNEXPECTED_NODE')
      return { id: m[1], role: m[2], name: JSON.parse(m[4]), input: m[2] === 'Edit' ? readNodeValue(line, m[1]) : null }
    })
    const before = methods.length < 4
    requireStep(new Set(nodes.map(n => n.id)).size === nodes.length && safeFormContext(nodes, state.windows, task, before), 'UNSAFE_VIEW')
    const find = (role, label) => {
      const matches = nodes.filter(n => n.role === role && n.name === label)
      requireStep(matches.length === 1, 'TARGET_CHANGED')
      return matches[0]
    }
    requireStep(nodes.filter(n => n.role === 'Text' && n.name === receipt).length === (before ? 0 : 1), 'RECEIPT_MISMATCH')
    for (const { node, value } of filled) {
      const current = find('Edit', node.name)
      requireStep(current.id === node.id && current.input?.value === value, 'VALUE_MISMATCH')
    }
    return { find, tree: state.tree, snapshotId: state.snapshotId }
  }
  function active(s) {
    return s.guardId === lease.guardId && s.windowId === windowId && s.appHandle === appHandle &&
      s.baselineForegroundRoot === lease.baselineForegroundRoot && s.active === true && s.stopped === false
  }
  async function check() {
    signal.throwIfAborted()
    const s = await bridge.status({ guardId: lease.guardId, signal })
    requireStep(active(s) && s.events.length === 1 + 3 * methods.length && s.events[0].kind === 'arm' &&
      s.events.every(e => e.windowId === windowId), 'GUARD_STOPPED')
    for (const [i, method] of methods.entries()) {
      const [bound, check, sent] = s.events.slice(1 + 3 * i)
      requireStep(bound.kind === 'request-bound' && check.kind === 'write-check' && sent.kind === 'self-dispatch' &&
        check.detail === `before-${method}` && [bound, check, sent].every(e => e.actorKind === 'task-self'), 'NATIVE_EVIDENCE_MISMATCH')
    }
    signal.throwIfAborted()
    if (session) requireStep(session.isAuthorized(), 'MODEL_REVOKED')
  }
  try {
    const initial = await observe()
    lease = await bridge.arm({ ...target, snapshotId: initial.snapshotId, editCount: 3, durationMs: timeoutMs, signal })
    requireStep(lease.guardId && active(lease) && lease.baselineForegroundRoot > 0 && String(lease.baselineForegroundRoot) !== windowId, 'NO_GUARD')
    let view = await observe()
    const edits = [{ field: task.field, value: task.value }, ...task.extraFields]
    const buttons = (task.confirmChoices ?? [task.confirm]).map(label => view.find('Button', label))
    async function choose(role, subgoal, choices) {
      if (!choices) return view.find(role, subgoal)
      const candidates = choices.map(label => {
        const node = view.find(role, label)
        requireStep(role !== 'Edit' || (node.input?.writable && !node.input.value), 'CANDIDATE_NOT_READY')
        return { role, label }
      })
      await check()
      if (!session) {
        const [provider, model] = task.route.split('/')
        const context = { taskId: task.taskId, agent: exec.agent, signal }
        const auth = manager.authorizeTask({ ...context, route: { provider, model, reasoningEffort: 'low' } })
        requireStep(auth?.ok, 'MODEL_NOT_AUTHORIZED')
        session = manager.startTask({ ...context, grant: auth.grant })
      }
      requireStep(session.isAuthorized(), 'MODEL_REVOKED')
      const index = proposedIndex(await session.judge({ subgoal, candidates }, { signal }))
      await check()
      requireStep(index !== null, 'MODEL_HANDOFF')
      const previous = view
      view = await observe()
      requireStep(view.tree === previous.tree, 'STALE_PROPOSAL')
      return view.find(role, choices[index])
    }
    for (const step of [...edits, { field: task.confirm }]) {
      const confirm = step.value === undefined
      requireStep(buttons.every(b => view.find('Button', b.name).id === b.id), 'BUTTON_CHANGED')
      const choices = confirm ? task.confirmChoices : step.field === task.field ? task.fieldChoices : undefined
      const node = await choose(confirm ? 'Button' : 'Edit', step.field, choices)
      requireStep(confirm || (node.input?.writable && !node.input.value), 'NOT_READY')
      await check()
      const method = confirm ? 'invoke' : 'setValue'
      const params = { ...target, elementId: node.id, snapshotId: `fast:${lease.guardId}:${view.snapshotId}` }
      if (!confirm) params.value = step.value
      methods.push(method)
      result.writes++
      const reply = await call(method, params, signal)
      requireStep(reply.dispatched === true && reply.foregroundChanged === false, 'UNCONFIRMED_WRITE')
      await check()
      if (!confirm) filled.push({ node, value: step.value })
      view = await observe()
      result.verifiedSteps++
    }
    await check()
    Object.assign(result, { outcome: 'verified', reason: 'OK', confirmation: 'verified' })
  } catch (error) {
    result.outcome = result.verifiedSteps < result.writes ? 'unknown' : 'handoff'
    result.reason = signal.aborted ? 'CANCELLED_OR_TIMEOUT' : error.stepCode ?? 'STEP_FAILED'
  } finally {
    if (session) {
      result.decisions = session.audit().map(d => ({ requests: d.dedicatedRequests, durationMs: d.durationMs, firstTextMs: d.firstTextMs }))
      result.modelCalls = result.decisions.reduce((count, d) => count + d.requests, 0)
      session.close()
    }
    if (lease?.guardId) {
      const end = await bridge.disarm({ guardId: lease.guardId })
      result.guardDisarmed = end.guardId === lease.guardId && end.active === false && end.stopped === false
      if (!result.guardDisarmed) Object.assign(result, { outcome: 'handoff', reason: 'DISARM_FAILED' })
    }
  }
  return result
}
