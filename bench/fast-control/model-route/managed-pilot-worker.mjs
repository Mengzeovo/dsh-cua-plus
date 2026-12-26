// Isolated DSH rc.4 worker. Only DSH resolves credentials. Never emit raw errors, headers or model text.
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { reserveLane } from './managed-reservation.mjs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { pilotEndpointFor } from '../../../fast-control/model-route/subscription.mjs'
import { assertWire, observeStream, fixture } from './managed-wire.mjs'
import { runIsolatedPilot } from './pilot.mjs'

const [mode, provider] = process.argv.slice(2)
const live = mode === 'approved-single-lane'
const info = { stage: 'setup', live, requests: 0, checks: [] }
const requireCheck = (ok, check) => { if (!ok) { info.refused ??= check; throw new Error('refused') } }
const environment = process.env
const read = file => readFileSync(file, 'utf8')
const nativeFetch = globalThis.fetch
globalThis.fetch = async () => { throw new Error('offline') }

async function main() {
  requireCheck(process.type === undefined && process.versions.electron && process.permission &&
    !process.permission.has('fs.write', environment.DSH_HOME) && !process.permission.has('child') && !process.permission.has('worker'), 'READ_ONLY')
  const model = provider === 'huoshan' ? 'deepseek-v4.1-flash-1214' : 'k3.2-flash'
  const route = { provider, model }
  const endpoint = pilotEndpointFor(route)
  requireCheck(endpoint && (mode === 'check' || mode === 'dry' || live), 'LANE')
  Object.assign(info, { provider, model, endpoint })
  const manifest = join(environment.DSH_INSTALL_DIR, 'package.json')
  const dsh = JSON.parse(read(manifest))
  requireCheck(dsh.name === '@deepseek-ai/dsh' && dsh.version === '0.3.0-rc.4', 'DSH')
  const req = createRequire(manifest)
  const load = name => import(pathToFileURL(req.resolve('@deepseek-ai/' + name)).href)
  info.stage = 'profile'
  const { parse } = req('yaml')
  const patch = join(environment.DSH_PROFILE_DIR, 'cordis.patch.yml')
  const config = () => {
    const lines = read(patch).split(/\r?\n/)
    const readBlock = (from, through) => parse(lines.slice(from - 1, through).join('\n'), { schema: 'core', maxAliasCount: 0 })
    const p = (provider === 'huoshan' ? readBlock(116, 129) : readBlock(130, 163))?.[provider]
    const policy = readBlock(206, 221)
    const match = p?.models?.filter(row => row.id === model)
    requireCheck(policy?.enabled === true && policy.allowedModels?.some(r => r.provider === provider && r.model === model), 'NOT_ALLOWED')
    requireCheck(/^[A-Z][A-Z0-9_]+$/.test(p?.apiKeyEnv ?? '') && match?.length === 1 && match[0].reasoningEfforts?.low === 'low', 'PROFILE')
    requireCheck(provider === 'huoshan' ? p.api === 'anthropic-messages' && p.baseURL + '/v1/messages?beta=true' === endpoint : !p.api && !p.baseURL, 'PROTOCOL')
    return { apiKeyEnv: p.apiKeyEnv, models: match, ...(p.api ? { api: p.api, baseURL: p.baseURL } : {}) }
  }
  const profile = config()
  info.stage = 'cordis'
  const { Context } = await load('cordis')
  const root = new Context()
  root.provide('launchEnvironment', { get: () => undefined, getFrom: () => undefined })
  info.stage = 'managed-store'
  const credentials = root.plugin((await load('dsh-credentials-local')).default, { dshHome: environment.DSH_HOME, watch: false })
  await credentials
  try {
    const store = root.get('credentials')
    const managed = async () => {
      const entry = await store.describe(profile.apiKeyEnv)
      return entry.configured === true && entry.source === 'file'
    }
    info.fileBacked = await managed()
    requireCheck(info.fileBacked, 'NO_MANAGED_CREDENTIAL')
    info.stage = 'policy'
    const llm = root.plugin((await load('dsh-llm')).default)
    await llm
    const policy = root.plugin((await load('dsh-tool-subagent/model-selection-settings')).default, { enabled: true, allowedModels: [route] })
    await policy
    info.stage = 'pi-ai'
    const pi = root.plugin(await load('dsh-llm-pi-ai'), { providers: { [provider]: profile } })
    await pi
    info.stage = 'ready'
    if (mode !== 'check') await exercise({ root, load, managed, route, endpoint,
      unchanged: () => JSON.stringify(config()) === JSON.stringify(profile) })
    await pi.dispose()
    await policy.dispose()
    await llm.dispose()
  } finally { await credentials.dispose() }
  info.stage = 'closed'
}

async function exercise({ root, load, managed, route, endpoint, unchanged }) {
  const { provider, model } = route
  const { createScope } = await load('dsh-scope')
  // No planner is mounted in the sandbox; neither selection nor dispatch can reach the chat agent.
  const agent = { id: 'pilot-only', model: { current: () => ({ provider: 'isolated', model: 'no-planner' }) } }
  const scope = createScope(root, agent)
  agent.ctx = scope.ctx
  root.provide('agents', { get: id => id === agent.id ? agent : undefined })
  const controller = new AbortController()
  const expiresAtMs = Date.now() + 95000
  let current
  const matches = r => r?.provider === provider && r.model === model
  const release = root.provide('cuaSubscription', {
    approvalFor({ taskId, purpose, agent: owner, route: r }) {
      if (purpose !== 'pilot' || owner !== agent || !matches(r) || !unchanged() || controller.signal.aborted) return
      if (![1, 2].some(n => taskId === `pilot:${provider}:S${n}`)) return
      return { approved: true, pilotApproved: true, purpose, permissionId: taskId, expiresAtMs, timeoutMs: 30000,
        route, endpoint, reasoningEffort: 'low' }
    },
    async prepareLockedCall(config, signal, binding) {
      requireCheck(matches(config) && config.reasoningEffort === 'low' && config.maxTokens === 256 &&
        binding.validate() && await managed() && info.checks.length < 3, 'PREPARE')
      const check = { headers: 0, fetches: 0, sent: 0 }
      info.checks.push(check)
      current = { check, signal, ...binding }
      const call = await root.llm.prepareCall(config, signal)
      return { call, requests: () => check.sent, confirmed: () => check.confirmed === true && check.fetches === 1 && check.headers === 1 }
    },
  })
  const baseURL = provider === 'huoshan' ? 'https://ark.cn-beijing.volces.com/api/plan' : 'https://api.kimi.com/coding/v1'
  root.on('llm-pi-ai/request-headers', (request, headers, next) => {
    requireCheck(current && ++current.check.headers === 1 && current.validate() && matches(request) && request.baseURL === baseURL, 'HEADERS')
    return next()
  })
  globalThis.fetch = async (url, init) => {
    const slot = current
    const { check, signal, payload } = slot
    requireCheck(!info.refused && check.headers === 1 && ++check.fetches === 1 && slot.validate() && !signal.aborted, 'ONE_POST')
    const { priorDecisions, candidates, subgoal } = JSON.parse(payload)
    const step = info.checks.length
    const expected = step === 3 ? '合成情境S2：在新任务中选择唯一的核对文号按钮' : '合成情境S1：选择唯一的确认下载按钮'
    const labels = step === 3 ? ['跳过核对', '核对文号'] : ['确认下载', '取消']
    check.prior = priorDecisions.length
    requireCheck(subgoal === expected && candidates.length === 2 && candidates.every((c, i) => c.label === labels[i]) &&
      check.prior === (step === 2 ? 1 : 0) && (step !== 2 || priorDecisions[0].choice === 'choose:0'), 'TASK_ISOLATION')
    const spec = { ...slot, route }
    try { assertWire(spec, url, init) } catch { requireCheck(false, 'WIRE') }
    check.wire = true
    if (!live) {
      check.sent = 1 // One simulated dispatch for the manager's transport contract; info.requests stays zero.
      return observeStream(fixture(spec), route, check)
    }
    requireCheck(info.requests === step - 1 && step <= 3 && await managed() && current === slot && slot.validate() && !signal.aborted, 'BUDGET')
    if (!info.requests) {
      // Reserve the entire lane once, before attempting I/O. Crashes and rejected calls burn the reservation.
      reserveLane(fileURLToPath(new URL('../../../.scratch/pilot-20261227/', import.meta.url)), provider)
    }
    check.sent = 1
    info.requests++
    check.at = new Date().toISOString()
    const response = await nativeFetch(endpoint, { ...init, redirect: 'error', signal: AbortSignal.any([signal, init.signal].filter(Boolean)) })
    requireCheck(response.url === endpoint && !response.redirected && slot.validate(), 'RESPONSE')
    return observeStream(response, route, check)
  }
  try {
    info.stage = 'judge'
    info.result = await runIsolatedPilot({ host: root, agent, route, signal: controller.signal })
  } finally {
    controller.abort()
    release()
    await scope.dispose()
  }
}

try { await main() } catch (error) {
  info.failure = ['ERR_ACCESS_DENIED', 'ERR_MODULE_NOT_FOUND', 'ERR_PACKAGE_PATH_NOT_EXPORTED', 'MODULE_NOT_FOUND'].includes(error?.code) ? error.code : 'STOP'
}
process.stdout.write('PILOT:' + JSON.stringify(info) + '\n', () => process.exit(info.failure ? 1 : 0))
