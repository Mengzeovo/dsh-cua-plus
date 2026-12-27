import assert from 'node:assert/strict'
import { installTaskModelRoute } from '../../../fast-control/model-route/plugin.mjs'
import { createLockedSubscription, endpointFor } from '../../../fast-control/model-route/subscription.mjs'

// Count actual sessions, not repeated authorization checks or the number of task results.
export function countSessions(manager, current) {
  const startTask = manager.startTask.bind(manager)
  manager.startTask = request => {
    const session = startTask(request)
    current().sample.modelSessions++
    return session
  }
  return manager
}

// Preserve the real selection policy and parser. The transport terminates in memory.
export async function installOfflineRoute({ root, agent, load, resolve }, current, { compactContext = false }) {
  const { default: Runtime, LlmAdapter, attributionHeaders } = await load('dsh-llm')
  const { default: Policy } = await import(new URL('./lib/model-selection-settings.js', resolve('@deepseek-ai/dsh-tool-subagent/package.json')))
  const route = { provider: 'kimi-coding', model: 'k3.2-flash' }
  const endpoint = endpointFor(route)
  await root.plugin(Runtime)
  await root.plugin(Policy, { enabled: true, allowedModels: [route] })
  agent.model = { current: () => ({ provider: 'offline-main', model: 'fixture' }) }
  const subscription = createLockedSubscription({ llm: root.llm, LlmAdapter, attributionHeaders, route,
    approvalFor: ({ taskId }) => ({ approved: true, purpose: 'execute', admitted04: true, permissionId: taskId,
      expiresAtMs: current().expiresAtMs, route, reasoningEffort: 'low', endpoint }),
    transport: { endpoint, billing: 'subscription-only', credential: 'isolated-temporary', fallback: false, retries: 0,
      async post(url, init) {
        const { sample } = current()
        sample.modelRequests++
        assert.equal(url, endpoint)
        const payload = JSON.parse(init.body).messages.at(-1).content
        const prompt = JSON.parse(payload)
        const candidate = prompt.candidates.find(c => ['文号', 'Confirm'].includes(c.label))
        const content = JSON.stringify({ action: 'choose', candidateId: candidate.candidateId })
        const frame = { model: route.model, choices: [{ index: 0, delta: { content }, finish_reason: 'stop' }] }
        const body = `data: ${JSON.stringify(frame)}\n\ndata: [DONE]\n\n`
        sample.judgments.push({ inputBytes: Buffer.byteLength(init.body), outputBytes: Buffer.byteLength(body),
          payloadBytes: Buffer.byteLength(payload), priorDecisions: prompt.priorDecisions?.length ?? 0 })
        return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
      },
    },
  })
  root.provide('cuaSubscription', subscription)
  await root.plugin({ name: 'test-fast', apply: ctx => installTaskModelRoute(ctx, { compactContext }) })
  countSessions(root.get('fastModelRoute'), current)
  return subscription
}
