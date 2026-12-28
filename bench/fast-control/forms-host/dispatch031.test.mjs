import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { installFastForm } from '../../../fast-control/forms/plugin.mjs'
import { trials } from '../accept031/receipt.mjs'
import { skipHost } from './fixture.mjs'
import { windowFixture } from './window.mjs'

// Count subscriptions at the host boundary, never bypass the real registry or its guards.
async function checkDispatch() {
  const { openHost } = await import('./harness.mjs')
  const host = await openHost(true)
  const { root, agent, registry, tool, bindCua, ToolStep, events } = host
  const hooks = ['tools/execute', 'tools/pre-execute', 'tools/ptc-dispatch-log', 'tools/result']
  let current, added, active = 0, removeGuard, activeAtResult
  const parents = []
  root.on('tools/pre-execute', (call, next) => {
    if (call.name === 'cua' && call.arguments.method === 'getState' && current.sample.received.writes.length) {
      if (current.scenario === 'short') return { kind: 'allow' }
      if (current.scenario === 'rejectRead') return { kind: 'deny', reason: 'Read refused' }
    }
    return next()
  })
  root.on('tools/post-execute', (call, _, next) => {
    if ((current.scenario === 'lost' && call.name === 'cua' && call.arguments.method === 'setValue') ||
        (current.scenario === 'outer' && call.name === 'cua_run_code' && current.sample.received.writes.length)) {
      return { kind: 'block', feedback: [{ type: 'text', text: 'Lost receipt' }] }
    }
    return next()
  })
  root.on('tools/result', call => {
    if (call.name === 'cua') parents.push(call.rootCallId)
    if (call.name === 'cua_fast_form') activeAtResult = active
  })
  const context = { tools: root.tools, on(name, listener) {
    // Interfere only with the form's copy of a real SDK result, never the host guard.
    const off = root.on(name, name !== 'tools/result' ? listener : (call, result) => {
      if (call.name === 'cua' && current.sample.received.writes.length) {
        if (current.scenario === 'duplicate' && call.arguments.method === 'setValue') listener(call, result)
        if (current.scenario === 'mismatched' && call.arguments.method === 'getState') call = { ...call, token: {} }
      }
      return listener(call, result)
    })
    added.push(name)
    active++
    return () => {
      active--
      off()
      if (current.scenario === 'cleanup' && name === 'tools/result') throw new Error('Synthetic disposer failure')
    }
  } }
  const bridge = Object.fromEntries(['arm', 'status', 'cancel', 'disarm'].map(name =>
    [name, args => current.bridge[name](args)]))
  installFastForm(root, bridge, (_, exec) => bindCua(context, exec))
  registry.register(tool('cua', (args, exec) => {
    assert.equal(active, hooks.length)
    if (current.scenario === 'deny' && !removeGuard) {
      // Added after the first action. This must still be a definite pre-dispatch refusal.
      removeGuard = root.tools.guard(call => {
        if (call.name === 'cua' && call.arguments.method === 'setValue') return { reason: 'Denied' }
      })
    }
    const value = current.receive(args)
    if (args.method === 'setValue') {
      // These are installed after the pair's own policy listener and guard.
      const isRead = call => call.name === 'cua' && call.arguments.method === 'getState'
      if (current.scenario === 'latePolicy') removeGuard = root.on('tools/pre-execute', (call, next) =>
        isRead(call) ? { kind: 'deny', reason: 'No read' } : next())
      if (current.scenario === 'lateGuard') removeGuard = root.tools.guard(call => isRead(call) ? { reason: 'No read' } : undefined)
    }
    if (current.scenario === 'abortRead' && args.method === 'getState' && current.sample.received.writes.length) current.controller.abort()
    if (current.scenario === 'endEdit' && args.method === 'setValue') exec.concludeTurn()
    if (current.scenario === 'endConfirm' && args.method === 'invoke') exec.concludeTurn()
    if (current.scenario === 'endRead' && args.method === 'getState' && current.sample.received.writes.length) exec.concludeTurn()
    if (current.scenario === 'foreground' && args.method === 'setValue') value.foregroundChanged = true
    if (current.scenario === 'wrongWindow' && args.method === 'getState' && current.sample.received.writes.length) value.windowId = '999'
    return value
  }))
  try {
    const denied = { reads: 2, reason: 'READBACK_DENIED' }
    const faults = {
      latePolicy: denied, lateGuard: denied, short: denied, rejectRead: denied,
      duplicate: { reads: 2 }, mismatched: { reads: 3 }, lost: { reads: 2 },
      abortRead: { reads: 3, aborted: true },
      foreground: { reads: 2, reason: 'UNCONFIRMED_WRITE' },
      wrongWindow: { reads: 3 }, outer: { reads: 3 },
      stop: { reads: 2, reason: 'GUARD_STOPPED' }, checkFailed: { reads: 2 },
      endEdit: { reads: 2, reason: 'TURN_ENDED' }, endRead: { reads: 3, reason: 'TURN_ENDED' },
      abortCheck: { reads: 2, aborted: true },
    }
    const separate = ['single', 'route', 'fieldChoices', 'confirmChoices']
    for (const scenario of ['normal', 'deny', 'cancel', 'cleanup', ...Object.keys(faults), 'endConfirm', ...separate, 'again']) {
      parents.length = 0
      added = []
      activeAtResult = undefined
      const [{ request: { args } }] = trials(scenario)
      // Exact matches need no model even when a route or alternatives are present.
      if (scenario === 'single') delete args.extraFields
      if (scenario === 'route') args.route = 'kimi-coding/k3.2-flash'
      if (scenario === 'fieldChoices') Object.assign(args, { field: '文号', fieldChoices: ['文号', '名称'] })
      if (scenario === 'confirmChoices') Object.assign(args, { confirm: 'Confirm', confirmChoices: ['Verify', 'Confirm'] })
      current = windowFixture({ args, scenario })
      const status = current.bridge.status
      current.bridge.status = async input => {
        const record = status(input)
        if (current.sample.received.writes.length === 1) {
          await new Promise(resolve => setImmediate(resolve))
          if (scenario === 'stop') return { ...record, active: false, stopped: true }
          if (scenario === 'checkFailed') throw Object.assign(new Error('status'), { dispatched: false })
          if (scenario === 'abortCheck') current.controller.abort()
        }
        return record
      }
      const { results: [{ result }], concluded } = await root.tools.execute({ agent, toolStep: ToolStep.capture(root.tools, agent),
        signal: current.controller.signal, calls: [{ id: scenario, name: 'cua_fast_form', arguments: JSON.stringify(args) }] })
      removeGuard?.()
      removeGuard = undefined
      const { calls, received, bridge } = current.sample
      assert.equal(activeAtResult, 0, 'form cleanup must precede the host result')
      assert.equal(active, 0, 'listeners must be removed before the tool returns')
      assert.equal(bridge.disarm, 1, scenario)
      const fault = faults[scenario]
      if (fault) {
        assert.equal(calls.filter(c => c.method === 'getState').length, fault.reads, scenario)
        assert.equal(received.writes.length, 1, scenario)
        assert.equal(received.confirmations.length, 0, scenario)
        if (fault.aborted) assert.equal(result.isError, true)
        else {
          assert.equal(result.value.outcome, 'unknown', scenario)
          assert.equal(result.value.verifiedSteps, 0, scenario)
          assert.equal(result.value.observations, fault.reads, scenario)
          if (fault.reason) assert.equal(result.value.reason, fault.reason, scenario)
          assert.equal(concluded, fault.reason === 'TURN_ENDED', scenario)
        }
      } else if (scenario === 'endConfirm') {
        assert.equal(concluded, true)
        assert.equal(result.value.reason, 'TURN_ENDED')
        assert.equal(result.value.outcome, 'unknown')
        assert.equal(received.confirmations.length, 1)
        assert.equal(calls.at(-1).method, 'invoke', 'no extra read after terminal confirmation')
      } else if (separate.includes(scenario)) {
        assert.equal(result.value.outcome, 'verified', scenario)
        assert.equal(result.value.modelCalls, 0, scenario)
        assert.equal(received.writes.length, scenario === 'single' ? 1 : 3)
        assert.equal(received.confirmations.length, 1)
        assert.equal(new Set(parents).size, calls.length, scenario)
      } else if (scenario === 'deny') {
        assert.equal(result.value.reason, 'DISPATCH_DENIED')
        assert.equal(received.writes.length, 0)
      } else if (scenario === 'cancel') {
        assert.equal(received.writes.length, 2)
        assert.equal(received.confirmations.length, 0)
      } else if (scenario === 'cleanup') {
        assert.equal(result.value.outcome, 'handoff')
        assert.equal(result.value.reason, 'BINDING_CLEANUP_FAILED')
        assert.equal(received.confirmations.length, 1)
      } else {
        assert.equal(result.value.outcome, 'verified')
        assert.equal(received.receipt, args.receipt)
        assert.equal(received.confirmations.length, 1)
        assert.equal(calls.length, 10)
        assert.deepEqual(calls.map(c => c.method), ['getState', 'getState', 'setValue', 'getState',
          'setValue', 'getState', 'setValue', 'getState', 'invoke', 'getState'])
        assert.equal(new Set(parents).size, 7, 'only the three setValue/readback pairs share a program')
        for (const i of [2, 4, 6]) assert.equal(parents[i], parents[i + 1])
        assert.equal(bridge.status, 9)
      }
      console.log(JSON.stringify({ scenario, operations: calls.length, subscriptions: added.length, active }))
      assert.deepEqual(added.sort(), hooks)
      assert.doesNotMatch(JSON.stringify([events, result]), /PRIVATE_TREE/)
    }
  } finally {
    await host.close()
  }
}

if (process.argv[2] === '--worker') await checkDispatch()
else test('dedicated: guarded edit/readback pairs and one set of listeners per form', { skip: skipHost }, () => {
  const electron = process.env.DSH_NODE_EXECUTABLE || process.env.DSH_ELECTRON_EXECUTABLE
  const run = spawnSync(electron, ['--expose-internals', fileURLToPath(import.meta.url), '--worker'], {
    windowsHide: true, timeout: 30000, encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  })
  assert.equal(run.status, 0, [run.error, run.stderr, run.stdout].join('\n'))
  console.log(run.stdout.trim())
})
