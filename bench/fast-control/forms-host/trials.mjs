import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { installFastForm } from '../../../fast-control/forms/plugin.mjs'
import { windowFixture } from './window.mjs'
import { openHost } from './harness.mjs'
import { countSessions, installOfflineRoute } from './offline-route.mjs'

const bytes = value => Buffer.byteLength(JSON.stringify(value))

async function run(host, cases, options) {
  const { root, agent, registry, dedicated, tool, bindCua, ToolStep, events } = host
  let current
  const subscription = await installOfflineRoute(host, () => current, options)
  const receiver = tool('cua', args => current.receive(args))
  if (dedicated) registry.register(receiver)
  else root.tools.register(receiver)
  const bridge = Object.fromEntries(['arm', 'status', 'cancel', 'disarm'].map(method =>
    [method, async input => current.bridge[method](input)]))
  installFastForm(root, bridge, bindCua)
  let base
  if (cases.some(entry => entry.variant === 'steps')) {
    const { createBaseManager, installSteps } = await import('../perf031/steps.mjs')
    base = countSessions(createBaseManager(root, subscription), () => current)
    installSteps(root, bridge, bindCua, base)
  }
  root.tools.guard(call => {
    if (call.name !== 'cua') return
    const { scenario, sample } = current
    sample.attempted.push(call.arguments)
    if (scenario === 'third-denied' && call.arguments.method === 'setValue' && sample.received.writes.length === 2) {
      return { reason: 'Synthetic denial before delivery' }
    }
  })
  root.on('tools/result', (call, result) => {
    if (call.name === 'cua_fast_form' || call.name === 'cua_perf_steps') {
      current.sample.result = result.value ?? null
      current.sample.errorCode = result.error?.info?.code ?? null
    }
  })
  const samples = []
  for (const entry of cases) {
    current = windowFixture(entry)
    const { sample } = current
    const id = randomUUID()
    const json = JSON.stringify(entry.args)
    assert.ok(['candidate', 'steps'].includes(entry.variant ?? 'candidate'))
    const name = entry.variant === 'steps' ? 'cua_perf_steps' : 'cua_fast_form'
    const calls = [dedicated ? { id, name, arguments: json } : { id, name: 'run_code',
      arguments: JSON.stringify({ code: `inspect(await tools.${name}(${json}))`, description: 'Complete the form' }) }]
    const toolStep = ToolStep.capture(root.tools, agent)
    const signal = AbortSignal.any([current.controller.signal, AbortSignal.timeout(45000)])
    const start = performance.now()
    const batch = await root.tools.execute({ agent, toolStep, signal, calls })
    sample.wallMs = performance.now() - start
    sample.outerCalls = batch.results.length
    const outer = batch.results[0].result
    sample.inputBytes = Buffer.byteLength(calls[0].arguments)
    sample.outputBytes = bytes(outer)
    sample.isError = outer.isError
    assert.doesNotMatch(JSON.stringify([events, outer]), /PRIVATE_TREE/)
    events.length = 0
    samples.push(sample)
  }
  base?.close()
  subscription.close()
  return samples
}

const { cases, options } = JSON.parse(readFileSync(0, 'utf8'))
const host = await openHost(process.argv[2] === 'dedicated')
try {
  process.stdout.write(JSON.stringify(await run(host, cases, options)))
} finally {
  await host.close()
}
