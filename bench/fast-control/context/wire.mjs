// Exercise the production manager and locked JSON transport. Only the host and SSE endpoint are synthetic.
import assert from 'node:assert/strict'
import { createModelRouteManager } from '../../../fast-control/model-route/index.mjs'
import { createLockedSubscription, endpointFor } from '../../../fast-control/model-route/subscription.mjs'

export const field = {
  input: { subgoal: '编号', candidates: [{ role: 'Edit', label: '文号' }, { role: 'Edit', label: '名称' }] },
  choice: 0,
}
export const confirm = {
  input: { subgoal: '确认', candidates: [{ role: 'Button', label: 'Verify' }, { role: 'Button', label: 'Confirm' }] },
  choice: 1,
}

export const documentChoice = {
  input: {
    subgoal: '打开已发布的文号 A-031，2026年12月，v1.10 正文',
    candidates: [
      { role: 'Link', label: 'A-013｜2026年12月｜v1.10 正文', state: '已发布' },
      { role: 'Link', label: 'A-031｜2026年11月｜v1.10 正文', state: '已发布' },
      { role: 'Link', label: 'A-031｜2026年12月｜v1.1 正文', state: '已发布' },
      { role: 'Link', label: 'A-031｜2026年12月｜v1.10 正文', state: '草稿' },
      { role: 'Link', label: 'A-031｜2026年12月｜v1.10 正文', state: '已发布' },
      { role: 'Link', label: 'A-031｜2026年12月｜v1.10 附件', state: '已发布' },
    ],
  },
  choice: 4,
}

export async function captureJudgments(steps, { compactContext = false } = {}) {
  const route = { provider: 'kimi-coding', model: 'k3.2-flash' }
  const endpoint = endpointFor(route)
  const agent = { id: 'fixture', model: { current: () => ({ provider: 'offline', model: 'main' }) }, ctx: { effect: () => () => {} } }
  const task = { agent, taskId: 'trial-031', route, signal: new AbortController().signal }
  const host = { agents: { get: () => agent }, get: name => name === 'subagentModelSelection' ? { allowedRoutes: () => [route] } : undefined }
  let adapter
  const llm = {
    registerAdapter(providers, value) { adapter = value; return () => { adapter = undefined } },
    async prepareCall(config, signal) {
      const prepared = await adapter.prepareCall(config.provider, config.model, signal)
      return { config, stream: options => prepared.stream(options) }
    },
  }
  const requests = []
  const expiresAtMs = Date.now() + 30000
  const subscription = createLockedSubscription({
    llm, LlmAdapter: class {}, attributionHeaders: () => ({}), route,
    approvalFor: ({ taskId }) => ({ approved: true, purpose: 'execute', admitted04: true, permissionId: taskId,
      route, endpoint, reasoningEffort: 'low', expiresAtMs }),
    transport: { endpoint, billing: 'subscription-only', credential: 'isolated-temporary', fallback: false, retries: 0,
      async post(url, { body }) {
        assert.equal(url, endpoint)
        const wire = JSON.parse(body).messages.at(-1).content
        const { choice } = steps[requests.length]
        requests.push({ body, wire })
        const candidateId = JSON.parse(wire).candidates[choice].candidateId
        const content = JSON.stringify({ action: 'choose', candidateId })
        const frame = { model: route.model, choices: [{ index: 0, delta: { content }, finish_reason: 'stop' }] }
        return new Response(`data: ${JSON.stringify(frame)}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } })
      },
    },
  })
  const manager = createModelRouteManager(host, { bindAgent: true, subscription, compactContext })
  try {
    const approval = manager.authorizeTask(task)
    assert.equal(approval.ok, true, approval.code)
    const session = manager.startTask({ ...task, grant: approval.grant })
    for (const { input, choice } of steps) {
      const result = await session.judge(input)
      assert.equal(result.proposal?.candidateIndex, choice, result.code)
      assert.equal(result.dedicatedRequests, 1)
    }
    assert.equal(requests.length, steps.length)
    assert.deepEqual(session.audit().map(entry => entry.inputBytes), requests.map(({ wire }) => Buffer.byteLength(wire)))
    return requests
  } finally {
    manager.close()
    subscription.close()
  }
}
