import { createModelRouteManager } from '../../../fast-control/model-route/index.mjs'

// 02 pilot only: fixed 2+1, no arbitrary user input, retry, route discovery or automatic second lane.
const scenarios = [
  ['S1', '选择唯一的确认下载按钮', ['确认下载', '取消'], [0, 0]],
  ['S2', '在新任务中选择唯一的核对文号按钮', ['跳过核对', '核对文号'], [1]],
]

export async function runIsolatedPilot({ host, agent, route, signal }) {
  const manager = createModelRouteManager(host, { bindAgent: true, purpose: 'pilot' })
  const result = { correct: 0, requests: 0, audit: [], cost: null, admitted: [] }
  try {
    for (const [id, goal, labels, expected] of scenarios) {
      const options = { agent, signal, route, taskId: `pilot:${route?.provider}:${id}` }
      const accepted = manager.authorizeTask(options)
      if (!accepted.ok) return { ...result, reason: accepted.code }
      const session = manager.startTask({ ...options, grant: accepted.grant })
      try {
        for (const answer of expected) {
          const decision = await session.judge({ subgoal: `合成情境${id}：${goal}`,
            candidates: labels.map(label => ({ role: 'button', label, state: 'enabled' })) })
          result.audit.push(session.audit().at(-1))
          result.requests += decision.dedicatedRequests
          if (decision.outcome !== 'proposal') return { ...result, reason: decision.code }
          if (decision.proposal.candidateIndex !== answer) return { ...result, reason: 'UNEXPECTED_DECISION' }
          result.correct++
        }
      } finally { session.close() }
    }
    return result
  } finally { manager.close() }
}
