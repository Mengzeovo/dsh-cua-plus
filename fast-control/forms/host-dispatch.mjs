import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { projectToolSchema } from '@deepseek-ai/dsh-tools'
import { ToolExecutionPipeline } from '@deepseek-ai/dsh-tools/pipeline'

function requireBound(ok) { if (!ok) throw new Error('FAST_CUA_UNAVAILABLE') }

// The scoped lookup was renamed after rc.4. Never fall back on a missing registration:
// the model-facing root and the SDK bindings do not have the same visibility.
function registration(tools, name, agent) {
  return (tools.getRegistration ?? tools.registered).call(tools, name, agent)
}

function notDispatched() {
  throw Object.assign(new Error('FAST_CUA_DENIED'), { dispatched: false })
}

// Nested SDK calls are not root tools. Never re-enter the enclosing run_code.
async function nested(ctx, exec, raw, args, signal) {
  const { agent, toolStep } = exec
  const pipeline = new ToolExecutionPipeline(ctx, {
    get(name, scope, step) {
      if (scope !== agent || step !== toolStep || name !== 'cua') return
      if (registration(ctx.tools, name, agent) !== raw) return
      const registry = ctx.tools.selectBaseRoot(agent)
      if (!registry.bindings(agent, toolStep).includes(raw)) return
      return raw
    },
  })
  const prepared = await pipeline.prepare({
    name: 'cua', schema: projectToolSchema(raw, true), arguments: args, agent, toolStep, signal, callId: randomUUID(), rootCallId: exec.rootCallId,
    parent: { token: exec.token, host: exec.host },
  })
  const outcome = prepared.kind === 'dispatch' ? await pipeline.dispatch(prepared.exec) : prepared
  const result = await pipeline.complete(prepared.exec, outcome)
  for (const context of result.additionalContexts ?? []) exec.deferContext(context)
  if (result.concludesTurn) exec.concludeTurn()
  if (prepared.kind !== 'dispatch') notDispatched()
  requireBound(result.isError === false && !result.concludesTurn)
  return result.value
}

// A dedicated CUA registry exposes no raw tool. Ask its scoped root to run exactly one
// binding. Program stdout is neither a receipt nor a channel for the accessibility tree.
function dedicated(ctx, exec, program) {
  const { agent, toolStep } = exec
  let current, offResult, closed = false
  const offLog = ctx.on('tools/ptc-dispatch-log', (dispatch, next) => {
    if (!current || dispatch.exec.rootCallId !== current.id || dispatch.agent !== agent || dispatch.name !== 'cua') return next()
    return Promise.resolve([{ type: 'text', text: `Guarded form: ${current.args.method}` }])
  })
  function dispose() {
    if (closed) return
    closed = true
    try { offResult?.() } finally { offLog() }
  }
  try {
    offResult = ctx.on('tools/result', (call, result) => {
      // Also cover registered callers other than the form runner that owns dispose().
      if (call.token === exec.token) return dispose()
      const op = current
      if (!op || call.rootCallId !== op.id || call.name !== 'cua') return
      if (op.receipt || call.agent !== agent || !op.parent || call.parent?.token !== op.parent || !isDeepStrictEqual(call.arguments, op.args)) {
        op.invalid = true
        return
      }
      // Only an actual denial before our guard admits the child proves non-dispatch.
      if (!op.child && result.isError) op.refused = true
      else if (call.token !== op.child) op.invalid = true
      op.receipt = result
    })
  } catch (error) {
    dispose()
    throw error
  }

  async function execute(args, signal) {
    requireBound(!closed && !current)
    const id = randomUUID()
    const code = `void (await tools.cua(${JSON.stringify(args)}))`
    const input = { code, description: 'Execute one guarded form operation' }
    const op = current = { id, args }
    let offGuard
    try {
      // Stay behind any guards registered since the previous operation.
      offGuard = ctx.tools.guard(call => {
        if (call.rootCallId !== id) return
        if (call.agent === agent && call.toolStep === toolStep && !signal.aborted) {
          if (!op.parent && call.callId === id && call.definition === program && isDeepStrictEqual(call.arguments, input)) {
            op.parent = call.token
            return
          }
          if (op.parent && !op.child && call.parent?.token === op.parent && call.name === 'cua' && isDeepStrictEqual(call.arguments, args)) {
            op.child = call.token
            return
          }
        }
        op.invalid = true
        return { reason: 'FAST_CUA_BINDING_MISMATCH' }
      })
      const batch = await ctx.tools.execute({ agent, toolStep, signal, calls: [
        { id, name: 'cua_run_code', arguments: JSON.stringify(input) },
      ] })
      for (const context of batch.additionalContexts ?? []) exec.deferContext(context)
      if (batch.concluded) exec.concludeTurn()
      const outer = batch.results[0]
      if (!op.invalid && !op.child && outer?.result?.isError && (op.refused || !op.parent)) notDispatched()
      requireBound(!op.invalid && !batch.concluded && batch.results.length === 1 && outer.callId === id &&
        outer.result?.isError === false && op.receipt?.isError === false)
      return op.receipt.value
    } finally {
      current = undefined
      offGuard?.()
    }
  }
  return { execute, dispose }
}

export function bindCua(ctx, exec) {
  const { agent, toolStep } = exec
  requireBound(agent && exec.token && exec.rootCallId && (!toolStep || toolStep.agent === agent))
  const raw = registration(ctx.tools, 'cua', agent)
  const program = ctx.tools.get('cua_run_code', agent)
  if (raw) requireBound(exec.parent && ctx.tools.get('run_code', agent))
  else requireBound(program && !exec.parent && program === registration(ctx.tools, 'cua_run_code', agent))
  let target, snapshot
  const scope = raw ? undefined : dedicated(ctx, exec, program)
  const call = async (method, params, signal) => {
    requireBound(['getState', 'setValue', 'invoke'].includes(method))
    const { appHandle, windowId } = params
    requireBound(typeof appHandle === 'string' && appHandle && typeof windowId === 'string' && windowId)
    target ??= { appHandle, windowId }
    requireBound(target.appHandle === appHandle && target.windowId === windowId)
    if (method === 'getState') {
      requireBound(isDeepStrictEqual(params, { ...target, showDiff: false, maxElements: 256, maxDepth: 16 }))
    } else {
      const { elementId, snapshotId, value } = params
      const match = typeof snapshotId === 'string' && /^fast:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}:(.+)$/i.exec(snapshotId)
      requireBound(match && match[1] === snapshot && typeof elementId === 'string' && elementId)
      const expected = { ...target, elementId, snapshotId }
      if (method === 'setValue') {
        requireBound(typeof value === 'string')
        expected.value = value
      }
      requireBound(isDeepStrictEqual(params, expected))
    }
    // Even a lost write receipt consumes the last observed snapshot.
    snapshot = undefined
    const linked = AbortSignal.any([exec.signal, signal])
    linked.throwIfAborted()
    const value = raw ? await nested(ctx, exec, raw, { method, params }, linked) :
      await scope.execute({ method, params }, linked)
    linked.throwIfAborted()
    if (method === 'getState') {
      requireBound(value?.appHandle === appHandle && value.windowId === windowId &&
        typeof value.snapshotId === 'string' && value.snapshotId)
      snapshot = value.snapshotId
    }
    return value
  }
  if (scope) call.dispose = scope.dispose
  return call
}
