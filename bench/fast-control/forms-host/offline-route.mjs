import assert from 'node:assert/strict'
import { choiceStream } from './offline-sse.mjs'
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
export async function installOfflineRoute({ root, agent, load, resolve }, current, options) {
  const { compactContext = false, offlineRoute: route = { provider: 'kimi-coding', model: 'k3.2-flash' } } = options
  const { default: Runtime, LlmAdapter, attributionHeaders } = await load('dsh-llm')
  const { default: Policy } = await import(new URL('./lib/model-selection-settings.js', resolve('@deepseek-ai/dsh-tool-subagent/package.json')))
  const endpoint = endpointFor(route)
  await root.plugin(Runtime)
  await root.plugin(Policy, { enabled: true, allowedModels: [route] })
  agent.model = { current: () => ({ provider: 'offline-main', model: 'fixture' }) }
  const subscription = createLockedSubscription({ llm: root.llm, LlmAdapter, attributionHeaders, route,
    approvalFor: ({ taskId }) => ({ approved: true, purpose: 'execute', permissionId: taskId,
      admitted04: current().admitted04 ?? options.admitted04 ?? true,
      expiresAtMs: current().expiresAtMs, route, reasoningEffort: 'low', endpoint }),
    transport: { endpoint, billing: 'subscription-only', credential: 'isolated-temporary', fallback: false, retries: 0,
      async post(url, init) {
        const { sample } = current()
        sample.modelRequests++
        assert.equal(url, endpoint)
        const body = JSON.parse(init.body)
        assert.equal(body.model, route.model)
        const payload = body.messages.at(-1).content
        const prompt = JSON.parse(payload)
        const candidate = prompt.candidates.find(c => ['文号', 'Confirm'].includes(c.label))
        const reply = choiceStream(route.model, { action: 'choose', candidateId: candidate.candidateId })
        sample.judgments.push({ inputBytes: Buffer.byteLength(init.body), outputBytes: reply.bytes,
          effort: body.reasoning_effort,
          payloadBytes: Buffer.byteLength(payload), priorDecisions: prompt.priorDecisions?.length ?? 0 })
        return reply.response
      },
    },
  })
  root.provide('cuaSubscription', subscription)
  await root.plugin({ name: 'test-fast', apply: ctx => installTaskModelRoute(ctx, { compactContext }) })
  countSessions(root.get('fastModelRoute'), current)
  return subscription
}
