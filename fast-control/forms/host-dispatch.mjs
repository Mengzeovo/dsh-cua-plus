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
  if (result.concludesTurn) endTurn(exec)
  if (prepared.kind !== 'dispatch') notDispatched()
  requireBound(result.isError === false)
  return result.value
}

function endTurn(exec) {
  exec.concludeTurn()
  throw new Error('FAST_CUA_TURN_ENDED')
}

// Independently pin the only read shape admitted across the host boundary.
function stateParams(target) {
  return { ...target, showDiff: false, maxElements: 256, maxDepth: 16 }
}

// The dedicated root can run one operation or one edit and its fixed readback.
// Only the host can admit the read; program output is never a receipt.
function dedicated(ctx, exec, program) {
  const { agent, toolStep } = exec
  let current, closed = false
  const hooks = [ctx.on('tools/ptc-dispatch-log', (dispatch, next) => {
    if (!current || dispatch.exec.rootCallId !== current.id || dispatch.agent !== agent || dispatch.name !== 'cua') return next()
    const method = current.read?.receipt ? 'getState' : current.args.method
    return Promise.resolve([{ type: 'text', text: `Guarded form: ${method}` }])
  })]
  function dispose() {
    if (closed) return
    closed = true
    let failed = false
    for (const off of hooks.reverse()) {
      try { off() } catch { failed = true }
    }
    requireBound(!failed)
  }
  try {
    hooks.push(ctx.on('tools/result', (call, result) => {
      // Also cover registered callers other than the form runner that owns dispose().
      if (call.token === exec.token) return dispose()
      const op = current
      if (!op || call.rootCallId !== op.id || call.name !== 'cua') return
      const step = op.receipt ? op.read : op
      if (!step || step.receipt || call.agent !== agent || call.toolStep !== toolStep || !op.parent ||
        call.parent?.token !== op.parent || !isDeepStrictEqual(call.arguments, step.args)) {
        op.invalid = true
        return
      }
      // The read can still be denied by a guard installed during the edit.
      if (step.child && call.token !== step.child) op.invalid = true
      else if (result.isError && (!step.child || (step === op.read && !step.dispatched))) step.refused = true
      else if (!step.child) op.invalid = true
      else if (!result.isError && result.concludesTurn) op.terminal = true
      step.receipt = result
    }))
    // A waterfall may be short-circuited. The synchronous guard below independently
    // requires the exact token that completed the asynchronous host checks.
    hooks.push(ctx.on('tools/pre-execute', async (call, next) => {
      const op = current
      if (!op?.read || call.rootCallId !== op.id || call.name !== 'cua' || call.arguments.method !== 'getState') return next()
      const read = op.read
      if (!op.invalid && op.child && op.receipt?.isError === false && !op.receipt.concludesTurn &&
          !read.started && call.agent === agent && call.toolStep === toolStep && call.parent?.token === op.parent &&
          isDeepStrictEqual(call.arguments, read.args)) {
        read.started = true
        try {
          await read.before(op.receipt.value)
          read.allowed = call.token
          return next()
        } catch (error) { read.error = error }
      }
      op.invalid = true
      return { kind: 'deny', reason: 'FAST_CUA_BINDING_MISMATCH' }
    }))
    // A later policy or guard can still refuse the read. Count dispatch, not its proposal.
    hooks.push(ctx.on('tools/execute', (call, next) => {
      const read = current?.read
      if (read?.child && read.child === call.token) {
        requireBound(!read.dispatched && !current.invalid && !closed)
        read.dispatched = true
        read.onDispatch()
      }
      return next()
    }))
  } catch (error) {
    dispose()
    throw error
  }

  async function execute(args, signal, read) {
    requireBound(!closed && !current)
    const id = randomUUID()
    const invoke = value => `void (await tools.cua(${JSON.stringify(value)}))`
    const code = read ? `${invoke(args)};${invoke(read.args)}` : invoke(args)
    const input = { code, description: read ? 'Fill and verify one guarded field' : 'Execute one guarded form operation' }
    const op = current = { id, args, read }
    let offGuard
    try {
      // Stay behind any guards registered since the previous operation.
      offGuard = ctx.tools.guard(call => {
        if (call.rootCallId !== id) return
        if (!closed && !op.invalid && call.agent === agent && call.toolStep === toolStep && !signal.aborted) {
          if (!op.parent && call.callId === id && call.definition === program && isDeepStrictEqual(call.arguments, input)) {
            op.parent = call.token
            return
          }
          const step = op.child ? read : op
          if (op.parent && step && !step.child && !step.receipt && call.parent?.token === op.parent && call.name === 'cua' &&
              (step === op || (read.allowed === call.token && call.token !== op.child)) && isDeepStrictEqual(call.arguments, step.args)) {
            step.child = call.token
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
      // A terminal edit denies its follow-up; the enclosing program may then fail.
      if (batch.concluded || op.terminal) endTurn(exec)
      const outer = batch.results[0]
      if (read && 'error' in read) throw read.error
      if (op.receipt?.isError === false && read?.refused) throw new Error('FAST_CUA_READBACK_DENIED')
      if (!op.invalid && !op.child && outer?.result?.isError && (op.refused || !op.parent)) notDispatched()
      requireBound(!op.invalid && batch.results.length === 1 && outer.callId === id &&
        outer.result?.isError === false && op.receipt?.isError === false &&
        (!read || (read.dispatched && read.receipt?.isError === false)))
      return (read ?? op).receipt.value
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
  const dispatch = async (method, params, signal, readback) => {
    requireBound(['getState', 'setValue', 'invoke'].includes(method))
    const { appHandle, windowId } = params
    requireBound(typeof appHandle === 'string' && appHandle && typeof windowId === 'string' && windowId)
    target ??= { appHandle, windowId }
    requireBound(target.appHandle === appHandle && target.windowId === windowId)
    if (method === 'getState') {
      requireBound(isDeepStrictEqual(params, stateParams(target)))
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
    const read = readback && { args: { method: 'getState', params: stateParams(target) },
      before: readback.before, onDispatch: readback.onDispatch }
    const value = raw ? await nested(ctx, exec, raw, { method, params }, linked) :
      await scope.execute({ method, params }, linked, read)
    linked.throwIfAborted()
    if (method === 'getState' || read) {
      requireBound(value?.appHandle === appHandle && value.windowId === windowId &&
        typeof value.snapshotId === 'string' && value.snapshotId)
      snapshot = value.snapshotId
    }
    return value
  }
  // Keep the generic three-argument binding incapable of requesting a paired invoke.
  const call = (method, params, signal) => dispatch(method, params, signal)
  if (scope) {
    call.dispose = scope.dispose
    call.setAndRead = (params, signal, readback) => {
      requireBound(typeof readback?.before === 'function' && typeof readback.onDispatch === 'function')
      return dispatch('setValue', params, signal, readback)
    }
  }
  return call
}
