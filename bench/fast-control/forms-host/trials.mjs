import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { windowFixture } from './window.mjs'
import { hostVersion, openHost } from './harness.mjs'
import { countSessions, installOfflineRoute } from './offline-route.mjs'

const bytes = value => Buffer.byteLength(JSON.stringify(value))

async function run(host, cases, options, clock) {
  const { installFastForm } = await import('../../../fast-control/forms/plugin.mjs')
  clock?.loaded()
  const { root, agent, registry, dedicated, tool, bindCua, ToolStep, events } = host
  let current
  const subscription = await installOfflineRoute(host, () => current, options)
  const receiver = tool('cua', args => {
    if (!clock && !current.sample.deliveryOffsetsMs) return current.receive(args)
    const at = performance.now() - current.started
    current.sample.deliveryOffsetsMs?.push(at)
    clock?.mark('receiver.start', at)
    try { return current.receive(args) } finally { clock?.mark('receiver.end') }
  })
  if (dedicated) registry.register(receiver)
  else root.tools.register(receiver)
  const bridge = Object.fromEntries(['arm', 'status', 'cancel', 'disarm'].map(method =>
    [method, async input => current.bridge[method](input)]))
  installFastForm(root, bridge, bindCua)
  if (clock && dedicated && cases.some(entry => entry.control)) {
    root.tools.register(tool('clock_probe', () => current.scenario === 'empty' ? {} : { ok: true }))
  }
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
      current.record?.('denied', { field: '标题' })
      return { reason: 'Synthetic denial before delivery' }
    }
  })
  root.on('tools/result', (call, result) => {
    if (call.name === 'cua_fast_form' || call.name === 'cua_perf_steps') {
      clock?.mark('form.result')
      current.sample.result = result.value ?? null
      current.sample.errorCode = result.error?.info?.code ?? null
    }
  })
  const samples = []
  for (const entry of cases) {
    const id = randomUUID()
    if (entry.control) assert.ok(clock && ['empty', 'small'].includes(entry.control))
    const trace = !entry.control && options.trace && []
    if (trace) assert.ok(!entry.args.fieldChoices && !entry.args.confirmChoices && !entry.variant, 'execution trace is F+0 only')
    const record = trace ? (kind, data, at = performance.now() - start) => {
      trace.push({ ...options.trace, taskId: entry.args.taskId, toolId: id, kind, at, ...data })
    } : undefined
    current = windowFixture(entry.control ? { args: {}, scenario: entry.control } : entry, record)
    current.admitted04 = entry.admitted04
    current.record = record
    const { sample } = current
    sample.hostVersion = hostVersion
    if (entry.captureReadback) Object.assign(sample, { taskId: entry.args.taskId, toolId: id })
    if (options.deliveryTiming) sample.deliveryOffsetsMs = []
    const json = JSON.stringify(entry.args)
    assert.ok(['candidate', 'steps'].includes(entry.variant ?? 'candidate'))
    const name = entry.variant === 'steps' ? 'cua_perf_steps' : 'cua_fast_form'
    const calls = [dedicated ? { id, name, arguments: json } : { id, name: 'run_code',
      arguments: JSON.stringify({ code: `inspect(await tools.${name}(${json}))`, description: 'Complete the form' }) }]
    if (entry.control) {
      const code = entry.control === 'empty' ? 'void 0' : 'inspect({ ok: true })'
      calls[0] = dedicated ? { id, name: 'clock_probe', arguments: '{}' } :
        { id, name: 'run_code', arguments: JSON.stringify({ code, description: 'Measure program overhead' }) }
    }
    const toolStep = ToolStep.capture(root.tools, agent)
    const signal = AbortSignal.any([current.controller.signal, AbortSignal.timeout(45000)])
    const onAbort = () => record('cancel')
    if (trace) signal.addEventListener('abort', onAbort, { once: true })
    sample.inputBytes = Buffer.byteLength(calls[0].arguments)
    record?.('tool.start', { inputBytes: sample.inputBytes }, 0)
    const start = performance.now()
    current.started = start
    clock?.start(start)
    const batch = await root.tools.execute({ agent, toolStep, signal, calls })
    sample.wallMs = performance.now() - start
    if (clock) sample.clock = clock.end(sample.wallMs)
    if (trace) signal.removeEventListener('abort', onAbort)
    sample.outerCalls = batch.results.length
    const outer = batch.results[0].result
    sample.outputBytes = bytes(outer)
    if (trace && !outer.isError && sample.result?.outcome === 'handoff') record('handoff', {}, sample.wallMs)
    record?.('tool.end', { outputBytes: sample.outputBytes }, sample.wallMs)
    if (trace) sample.events = trace
    sample.isError = outer.isError
    assert.doesNotMatch(JSON.stringify([events, outer]), /PRIVATE_TREE/)
    events.length = 0
    samples.push(sample)
    if (clock && options.stream) process.stdout.write(JSON.stringify({ sample }) + '\n')
  }
  base?.close()
  subscription.close()
  return samples
}

const { cases, options } = JSON.parse(readFileSync(0, 'utf8'))
const clock = options.diagnostic ? (await import('../latency031/probes.mjs')).installProbes() : null
const host = await openHost(process.argv[2] === 'dedicated', Boolean(clock && options.retained))
let samples
try {
  samples = await run(host, cases, options, clock)
} finally {
  const release = await host.close(clock)
  if (clock && options.stream) process.stdout.write(JSON.stringify({ release }) + '\n')
  else if (release && samples?.length) samples.at(-1).release = release
}
if (!clock || !options.stream) process.stdout.write(JSON.stringify(samples))
