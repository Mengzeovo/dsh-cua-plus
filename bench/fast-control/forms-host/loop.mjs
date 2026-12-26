// Only the endpoints are synthetic. Exercise the installed ToolsService, policy and LlmRuntime together.
import assert from 'node:assert/strict'
import { snapshot } from '../forms/receipt.mjs'
import { installFastForm } from '../../../fast-control/forms/plugin.mjs'
import { installTaskModelRoute } from '../../../fast-control/model-route/plugin.mjs'
import { createLockedSubscription, endpointFor } from '../../../fast-control/model-route/subscription.mjs'

export async function checkLoop({ root, agent, registry, dedicated, load, resolve, tool, bindCua, events, ToolStep }) {
  const { default: Runtime, LlmAdapter, attributionHeaders } = await load('dsh-llm')
  const { default: Policy } = await import(new URL('./lib/model-selection-settings.js', resolve('@deepseek-ai/dsh-tool-subagent/package.json')))
  const route = { provider: 'huoshan', model: 'deepseek-v4.1-flash-1214' }
  const endpoint = endpointFor(route), prompts = []
  await root.plugin(Runtime)
  await root.plugin(Policy, { enabled: true, allowedModels: [route] })
  agent.model = { current: () => ({ provider: 'offline-main', model: 'fixture' }) }
  const expiresAtMs = Date.now() + 30000
  const port = createLockedSubscription({ llm: root.llm, LlmAdapter, attributionHeaders, route,
    approvalFor: ({ taskId }) => ({ approved: true, purpose: 'execute', admitted04: true, permissionId: taskId,
      expiresAtMs, route, reasoningEffort: 'low', endpoint }),
    transport: { endpoint, billing: 'subscription-only', credential: 'isolated-temporary', fallback: false, retries: 0,
      async post(url, init) {
        assert.equal(url, endpoint)
        const prompt = JSON.parse(JSON.parse(init.body).messages.at(-1).content)
        prompts.push(prompt)
        const selected = prompt.candidates.find(c => ['编号', '确定'].includes(c.label))
        const content = JSON.stringify({ action: 'choose', candidateId: selected.candidateId })
        const frame = { model: route.model, choices: [{ index: 0, delta: { content }, finish_reason: 'stop' }] }
        return new Response(`data: ${JSON.stringify(frame)}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } })
      },
    },
  })
  root.provide('cuaSubscription', port)
  await root.plugin({ name: 'test-fast', apply: installTaskModelRoute })
  const target = { windowId: '202', appHandle: 'opaque' }
  const lease = { ...target, guardId: '1ed47a28-5702-4448-905e-0063aa590eef', active: true, stopped: false, baselineForegroundRoot: 99 }
  const bridge = { arm: async () => lease, status: async () => snapshot(lease, clicks ? ['setValue', 'invoke'] : value ? ['setValue'] : []), disarm: async () => ({ ...lease, active: false }) }
  let value = '', clicks = 0, views = 0
  const receiver = tool('cua', ({ method, params }) => {
    if (method === 'getState') {
      const tree = ['- [42/202] Window "PRIVATE_TREE"',
        `  - [42/21] Edit valueWritable=true "编号" = "${value}"`,
        '  - [42/22] Edit valueWritable=true "备注" = ""', '  - [42/23] Button "校验"', '  - [42/24] Button "确定"',
        `  - [42/25] Text "${clicks ? "done" : "ready"}"`].join("\n")
      return { ...target, tree, snapshotId: 'view-' + ++views, truncated: false, hasUnreadableElements: false,
        windows: [{ windowId: target.windowId, title: 'PRIVATE_TREE', isOnScreen: true }] }
    }
    assert.equal(params.snapshotId, `fast:${lease.guardId}:view-${views}`)
    if (method === 'setValue') { assert.equal(params.elementId, '42/21'); value = params.value }
    else { assert.equal(method, 'invoke'); assert.equal(params.elementId, '42/24'); clicks++ }
    return { dispatched: true, foregroundChanged: false }
  })
  if (dedicated) registry.register(receiver)
  else root.tools.register(receiver)
  installFastForm(root, bridge, bindCua)
  const args = { ...target, enabled: true, taskId: 'offline-loop', value: 'private-value', field: '文号', confirm: '确认',
    fieldChoices: ['编号', '备注'], confirmChoices: ['校验', '确定'], route: `${route.provider}/${route.model}`, receipt: 'done', timeoutMs: 8000 }
  const json = JSON.stringify(args)
  const result = await root.tools.execute({ agent, toolStep: ToolStep.capture(root.tools, agent), signal: AbortSignal.timeout(15000),
    calls: [dedicated ? { id: 'loop', name: 'cua_fast_form', arguments: json } : { id: 'loop', name: 'run_code',
      arguments: JSON.stringify({ code: `inspect(await tools.cua_fast_form(${json}))`, description: 'Check real task plugin' }) }],
  })
  const response = result.results[0].result
  assert.equal(response.isError, false, response.error?.message)
  assert.match(JSON.stringify(response), /verified/)
  assert.deepEqual([value, clicks, views, prompts.length], ['private-value', 1, 6, 2], JSON.stringify(response))
  assert.equal(prompts[1].priorDecisions.length, 1)
  assert.doesNotMatch(JSON.stringify(prompts), /PRIVATE_TREE|private-value|opaque|42\//)
  assert.doesNotMatch(JSON.stringify(events), /PRIVATE_TREE/)
  port.close()
}
