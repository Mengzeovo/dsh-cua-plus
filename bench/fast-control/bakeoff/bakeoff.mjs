import { createModelRouteManager } from '../../../fast-control/model-route/index.mjs'
import { questions } from './cases.mjs'
import { summarize } from './score.mjs'

const routes = [
  { provider: 'huoshan', model: 'deepseek-v4.1-flash-1214' },
  { provider: 'kimi-coding', model: 'k3.2-flash' },
]
const names = ['main-long', 'main-short', 'huoshan-low', 'kimi-coding-low', 'huoshan-high', 'kimi-coding-high']

// Four intentionally naive strategies exercise classification. No claims about actual providers.
function offline(group) {
  const route = { provider: 'synthetic', model: group }
  let requests = 0
  const llm = { prepareCall: config => ({ config, async *stream(options) {
    requests++
    const { candidates } = JSON.parse(options.messages[0].content[0].text)
    const choice = { action: 'choose', candidateId: candidates[0].candidateId }
    if (group === 'kimi-coding-low') choice.candidateId = candidates[1].candidateId
    const stop = group.startsWith('main-') && candidates[0].state !== '就绪'
    yield { type: 'text-delta', index: 0, text: JSON.stringify(stop ? { action: 'stop' } : choice) }
    yield { type: 'finish', reason: { kind: 'stop' } }
  } }) }
  const manager = createModelRouteManager({ llm }, { policyResolver: () => ({ status: 'authorized', routes: [route] }),
    dedicatedRequestCounter: () => requests })
  return { manager, start(id) {
    return manager.startTask({ taskId: id, mainRoute: { provider: 'fixture', model: 'driver' },
      grant: { enabled: true, permissionSource: 'offline', route, dataDestination: route.provider,
        reasoningEffort: 'low', reasoningEfforts: ['low'], maxCalls: 1, maxInputBytes: 4096, maxOutputTokens: 256, timeoutMs: 5000 } })
  } }
}

async function judge(session, { id, input }, order, cold) {
  try {
    const { proposal } = await session.judge(input)
    return { id, order, cold, proposal, audit: session.audit()[0] }
  } finally { session.close() }
}

export async function runOffline(split = 'blind') {
  const cases = questions(split)
  const long = questions(split, true)
  const active = names.slice(0, 4)
  const lanes = active.map(offline)
  const samples = active.map(() => [])
  try {
    for (const [i, item] of cases.entries()) {
      const rotation = [1, 2, 3].map((_, n) => 1 + (i + n) % 3)
      for (const [order, lane] of [0, ...rotation].entries()) {
        samples[lane].push(await judge(lanes[lane].start(item.id), lane ? item : long[i], order, i === 0))
      }
    }
  } finally { for (const lane of lanes) lane.manager.close() }
  return { mode: 'synthetic-offline', split, realRequests: 0, admitted: [], reason: 'NO_REAL_COMPARISON',
    missing: names.slice(4), groups: active.map((group, i) => summarize(group, samples[i])) }
}

// Host-only. One expressly approved lane per run; no implicit comparison or retry.
export async function runIsolatedBakeoff({ host, agent, signal, route, runId, split = 'blind' }) {
  const lane = routes.find(r => r.provider === route?.provider && r.model === route?.model)
  const report = { mode: 'isolated-host', split, admitted: [], missing: [...names], groups: [] }
  if (!lane || (route.reasoningEffort !== undefined && route.reasoningEffort !== 'low')) return { ...report, reason: 'ROUTE_NOT_ALLOWED' }
  if (typeof runId !== 'string' || !/^[A-Za-z0-9_-]{1,32}$/.test(runId)) return { ...report, reason: 'INVALID_RUN' }
  const manager = createModelRouteManager(host, { bindAgent: true, purpose: 'bakeoff' })
  const samples = []
  const group = `${lane.provider}-low`
  const batch = questions(split)
  let reason = 'MISSING_REAL_MAIN_BASELINE'
  try {
    for (const item of batch) {
      const task = { taskId: `b04:${runId}:${item.id}`, agent, signal, route: lane }
      const approved = manager.authorizeTask(task)
      if (!approved.ok) { reason = approved.code; break }
      const session = manager.startTask({ ...task, grant: approved.grant })
      const sample = await judge(session, item, 0, samples.length === 0)
      samples.push(sample)
      if (sample.audit.outcome !== 'proposal') { reason = sample.audit.code; break }
    }
  } finally { manager.close() }
  if (samples.length) {
    report.groups.push(summarize(group, samples, false))
    report.missing = names.filter(name => name !== group)
  }
  return { ...report, reason, unattempted: batch.length - samples.length }
}
