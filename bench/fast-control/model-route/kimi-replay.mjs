// Offline only. Exercise the plugin entry, bound manager and locked adapter;
// replace the host runtime and the final POST, never read credentials or open a socket.
import { randomUUID } from 'node:crypto'
import { choiceStream } from '../forms-host/offline-sse.mjs'
import { installTaskModelRoute } from '../../../fast-control/model-route/plugin.mjs'
import { createLockedSubscription, endpointFor } from '../../../fast-control/model-route/subscription.mjs'

const route = { provider: 'kimi-coding', model: 'k3.2-flash' }
const endpoint = endpointFor(route)
export const field = { subgoal: '编号', candidates: [{ role: 'Edit', label: '文号' }, { role: 'Edit', label: '名称' }] }
export const confirm = { subgoal: '确认', candidates: [{ role: 'Button', label: 'Verify' }, { role: 'Button', label: 'Confirm' }] }

// The simulated host supplies a single-use task approval only inside this fixture.
export function openReplay({ approved = true, admitted04, compactContext, respond } = {}) {
  const taskId = randomUUID(), controller = new AbortController()
  let sessions = 0
  const agent = { id: 'offline-agent', model: { current: () => ({ provider: 'main', model: 'fixture' }) },
    ctx: { effect(setup, name) {
      if (name === 'fastModelRoute.task') sessions++
      return setup()
    } } }
  const task = { agent, taskId, signal: controller.signal, route: { ...route, reasoningEffort: 'low' } }
  const approval = { approved, purpose: 'execute', permissionId: taskId, endpoint, route,
    reasoningEffort: 'low', expiresAtMs: Date.now() + 30000 }
  if (admitted04 !== undefined) approval.admitted04 = admitted04
  const posts = []
  let adapter, manager, fallback = 0
  const llm = {
    registerAdapter(_, instance) { adapter = instance; return () => { adapter = null } },
    async prepareCall(config, signal) {
      const call = await adapter.prepareCall(config.provider, config.model, signal)
      let sent = false
      return { config, stream(options) {
        if (sent) throw new Error('reused prepared call')
        sent = true
        return call.stream(options)
      } }
    },
  }
  const subscription = createLockedSubscription({ llm, LlmAdapter: class {}, route, attributionHeaders: () => ({}),
    approvalFor: request => request.agent === agent && request.taskId === taskId ? approval : undefined,
    transport: { endpoint, billing: 'subscription-only', credential: 'isolated-temporary', fallback: false, retries: 0,
      async post(url, { body, signal }) {
        const message = JSON.parse(body)
        const payload = JSON.parse(message.messages.at(-1).content)
        posts.push({ url, body, message, payload, signal })
        const selected = payload.candidates.find(c => ['文号', 'Confirm'].includes(c.label))
        const proposal = respond ? respond({ payload, controller, approval, posts }) : { action: 'choose', candidateId: selected?.candidateId }
        if (proposal instanceof Response) return proposal
        const reply = choiceStream(route.model, proposal)
        posts.at(-1).responseBytes = reply.bytes
        return reply.response
      },
    },
  })
  const host = {
    inject(_, setup) { setup(this) },
    provide(name, service) { if (name === 'fastModelRoute') manager = service },
    effect: setup => setup(),
    agents: { get: id => id === agent.id ? agent : undefined },
    llm: { prepareCall() { fallback++; throw new Error('unlocked adapter') } },
    get: key => key === 'subagentModelSelection' ? { allowedRoutes: () => [route] } : undefined,
  }
  installTaskModelRoute(host, { subscription, compactContext })
  return { manager, task, posts, fallback: () => fallback, sessions: () => sessions,
    close() { manager.close(); subscription.close() } }
}
