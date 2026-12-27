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
  const hooks = ['tools/ptc-dispatch-log', 'tools/result']
  let current, added, active = 0, removeGuard, activeAtResult
  root.on('tools/result', call => {
    if (call.name === 'cua_fast_form') activeAtResult = active
  })
  const context = { tools: root.tools, on(name, listener) {
    const off = root.on(name, listener)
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
  registry.register(tool('cua', args => {
    assert.equal(active, 2)
    if (current.scenario === 'deny' && !removeGuard) {
      // Added after the first action. This must still be a definite pre-dispatch refusal.
      removeGuard = root.tools.guard(call => {
        if (call.name === 'cua' && call.arguments.method === 'setValue') return { reason: 'Denied' }
      })
    }
    return current.receive(args)
  }))
  try {
    for (const scenario of ['normal', 'deny', 'cancel', 'cleanup', 'again']) {
      added = []
      activeAtResult = undefined
      const [{ request: { args } }] = trials(scenario)
      current = windowFixture({ args, scenario })
      const { results: [{ result }] } = await root.tools.execute({ agent, toolStep: ToolStep.capture(root.tools, agent),
        signal: current.controller.signal, calls: [{ id: scenario, name: 'cua_fast_form', arguments: JSON.stringify(args) }] })
      removeGuard?.()
      const { calls, received, bridge } = current.sample
      assert.equal(activeAtResult, 0, 'form cleanup must precede the host result')
      assert.equal(active, 0, 'listeners must be removed before the tool returns')
      assert.equal(bridge.disarm, 1)
      if (scenario === 'deny') {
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
else test('dedicated: one listener pair per registered form, cleaned on success, denial and cancellation', { skip: skipHost }, () => {
  const electron = process.env.DSH_NODE_EXECUTABLE || process.env.DSH_ELECTRON_EXECUTABLE
  const run = spawnSync(electron, ['--expose-internals', fileURLToPath(import.meta.url), '--worker'], {
    windowsHide: true, timeout: 30000, encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  })
  assert.equal(run.status, 0, [run.error, run.stderr, run.stdout].join('\n'))
  console.log(run.stdout.trim())
})
