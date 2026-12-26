import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { projectToolSchema } from '@deepseek-ai/dsh-tools'
import { ToolExecutionPipeline } from '@deepseek-ai/dsh-tools/pipeline'

function requireBound(ok) { if (!ok) throw new Error('FAST_CUA_UNAVAILABLE') }

function notDispatched() {
  throw Object.assign(new Error('FAST_CUA_DENIED'), { dispatched: false })
}

// Nested SDK calls are not root tools. Never re-enter the enclosing run_code.
async function nested(ctx, exec, raw, args, signal) {
  const { agent, toolStep } = exec
  const pipeline = new ToolExecutionPipeline(ctx, {
    get(name, scope, step) {
      if (scope !== agent || step !== toolStep || name !== 'cua') return
      if (ctx.tools.registered(name, agent) !== raw) return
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
async function dedicated(ctx, exec, program, args, signal) {
  const { agent, toolStep } = exec
  const id = randomUUID()
  const code = `void (await tools.cua(${JSON.stringify(args)}))`
  const input = { code, description: 'Execute one guarded form operation' }
  const denial = { reason: 'FAST_CUA_BINDING_MISMATCH' }
  let parent, child, receipt, invalid = false, refused = false
  const dispose = []
  try {
    dispose.push(ctx.on('tools/ptc-dispatch-log', (dispatch, next) => {
      if (dispatch.exec.rootCallId !== id || dispatch.agent !== agent || dispatch.name !== 'cua') return next()
      return Promise.resolve([{ type: 'text', text: `Guarded form: ${args.method}` }])
    }))
    dispose.push(ctx.tools.guard(call => {
      if (call.rootCallId !== id) return
      if (call.agent === agent && call.toolStep === toolStep && !signal.aborted) {
        if (!parent && call.callId === id && call.definition === program && isDeepStrictEqual(call.arguments, input)) {
          parent = call.token
          return
        }
        if (parent && !child && call.parent?.token === parent && call.name === 'cua' && isDeepStrictEqual(call.arguments, args)) {
          child = call.token
          return
        }
      }
      invalid = true
      return denial
    }))
    dispose.push(ctx.on('tools/result', (call, result) => {
      if (call.rootCallId !== id || call.name !== 'cua') return
      if (receipt || call.agent !== agent || !parent || call.parent?.token !== parent || !isDeepStrictEqual(call.arguments, args)) {
        invalid = true
        return
      }
      // Only an actual denial before our guard admits the child proves non-dispatch.
      if (!child && result.isError) refused = true
      else if (call.token !== child) invalid = true
      receipt = result
    }))
    const batch = await ctx.tools.execute({ agent, toolStep, signal, calls: [
      { id, name: 'cua_run_code', arguments: JSON.stringify(input) },
    ] })
    for (const context of batch.additionalContexts ?? []) exec.deferContext(context)
    if (batch.concluded) exec.concludeTurn()
    const outer = batch.results[0]
    if (!invalid && !child && outer?.result?.isError && (refused || !parent)) notDispatched()
    requireBound(!invalid && !batch.concluded && batch.results.length === 1 && outer.callId === id &&
      outer.result?.isError === false && receipt?.isError === false)
    return receipt.value
  } finally {
    for (const off of dispose.reverse()) off()
  }
}

export function bindCua(ctx, exec) {
  const { agent, toolStep } = exec
  requireBound(agent && exec.token && exec.rootCallId && (!toolStep || toolStep.agent === agent))
  const raw = ctx.tools.registered('cua', agent)
  const program = ctx.tools.get('cua_run_code', agent)
  if (raw) requireBound(exec.parent && ctx.tools.get('run_code', agent))
  else requireBound(program && !exec.parent && program === ctx.tools.registered('cua_run_code', agent))
  let target, snapshot
  return async (method, params, signal) => {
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
      await dedicated(ctx, exec, program, { method, params }, linked)
    linked.throwIfAborted()
    if (method === 'getState') {
      requireBound(value?.appHandle === appHandle && value.windowId === windowId &&
        typeof value.snapshotId === 'string' && value.snapshotId)
      snapshot = value.snapshotId
    }
    return value
  }
}
