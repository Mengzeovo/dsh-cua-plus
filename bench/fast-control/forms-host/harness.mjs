// Isolated, offline DSH. Only the terminal CUA receiver is synthetic: no Windows provider, desktop or model.
import assert from 'node:assert/strict'
import { createRequire, registerHooks } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { offlineVersion } from './offline-version.mjs'

assert.ok(process.versions.electron && !process.type)
const requireHost = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'))
export const hostVersion = offlineVersion(requireHost)
const resolve = spec => pathToFileURL(requireHost.resolve(spec)).href
const load = name => import(resolve('@deepseek-ai/' + name))
const { Context } = await load('cordis')
const { createScope } = await load('dsh-scope')
const { default: Tools, defineTool } = await load('dsh-tools')
const { ToolStep } = await load('dsh-tools/pipeline')
const { PtcToolRegistry } = await load('dsh-tool-registry-ptc')

export async function openHost(dedicated, retained = false) {
  const root = new Context()
  const events = []
  const agent = { id: 'offline', session: { id: 'form', firstLiveSeq: 0, header: { isSeeded: false },
    append: (...args) => events.push(args) } }
  root.provide('systemPrompt', { tools: () => () => {}, section: () => () => {}, getSectionOrder: () => 0 })
  root.provide('sandbox', {})
  root.provide('sandboxPolicy', { defaultMode: undefined, resolve: () => ({ mode: 'danger-full-access', workspaceRoot: process.cwd() }) })
  root.provide('workingDirectory', { ensure: async () => process.cwd() })
  root.provide('agents', { list: () => [agent], get: id => id === agent.id ? agent : undefined })
  await root.plugin(Tools)
  await root.plugin((await load('dsh-fs-local')).default)
  await root.plugin((await load('dsh-subprocess-local')).default)
  const temporary = !dedicated && !retained
  const scopedRepl = hostVersion === '0.4.0-rc.1'
  const runtime = root.plugin((await load('dsh-ptc-runtime-node')).default, {
    ...(!scopedRepl && { executionMode: temporary ? 'per-call' : 'persistent-in-memory', scriptPersistence: false }),
  })
  await runtime
  const scope = createScope(root, agent)
  agent.ctx = scope.ctx
  // 0.4 removed the per-call setting. For the temporary-process control only,
  // omit the owner at the public runtime boundary. Keep bindings, policy and exit wait.
  const provider = root.ptcRuntime
  const program = scopedRepl && temporary ? Object.create(provider, {
    retainsState: { value: false },
    resolve: { value: ({ stateOwner, ...request }) => provider.resolve(request) },
    run: { value: spec => provider.run(spec) },
  }) : provider
  const registry = new PtcToolRegistry(root, { name: dedicated ? 'cua_run_code' : 'run_code', runtime: program })
  if (dedicated) {
    await root.plugin(await load('dsh-tool-registry-native'))
    root.tools.include(registry)
  } else root.tools.setRoot(registry)
  const tool = (name, execute) => defineTool({ name, description: 'Isolated fixture', execute,
    parameters: name === 'cua' ? { method: { type: 'string' }, params: { type: 'object', additionalProperties: true } } : {},
    output: { schema: { type: 'object', additionalProperties: true }, render: (_, result) => [{ type: 'text', text: JSON.stringify(result) }] } })
  const pipelineUrl = resolve('@deepseek-ai/dsh-tools/pipeline')
  const toolsUrl = resolve('@deepseek-ai/dsh-tools')
  const hooks = registerHooks({ resolve(spec, context, next) {
    if (spec === '@deepseek-ai/dsh-tools') return { url: toolsUrl, shortCircuit: true }
    if (spec === '@deepseek-ai/dsh-tools/pipeline') return { url: pipelineUrl, shortCircuit: true }
    return next(spec, context)
  } })
  const { bindCua } = await import('../../../fast-control/forms/host-dispatch.mjs')
  hooks.deregister()
  return { root, agent, registry, dedicated, load, resolve, tool, bindCua, events, ToolStep,
    async close(clock) {
      let release
      if (clock) {
        const start = performance.now()
        clock.start(start, 'release.start')
        await root.ptcRuntime.release(agent)
        release = clock.end(performance.now() - start, 'release.end')
      } else if (dedicated || retained) await root.ptcRuntime.release(agent)
      await scope.dispose()
      await runtime.dispose()
      return release
    },
  }
}
