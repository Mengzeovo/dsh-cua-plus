// 离线集成测试子进程：在 ELECTRON_RUN_AS_NODE 下注入进程内 fetch 替身，绝不联网、不读凭据。
import fs from 'node:fs'
import { runIsolatedPilotHost } from '../../../../fast-control/model-route/pilot/host-runner.mjs'
import { resolveRouteTarget } from '../../../../fast-control/model-route/pilot/plan.mjs'

const scenario = process.argv[2]
const dshInstallDir = process.env.PILOT_TEST_DSH_INSTALL
const ledgerDir = process.env.PILOT_TEST_LEDGER_DIR
const HS = 'huoshan/deepseek-v4.1-flash-1214'
const KM = 'kimi-coding/k3.2-flash'
const HS_KEY = 'sk-pilot-test-HUOSHAN-0123456789abcdef'
const KM_KEY = 'sk-pilot-test-KIMI-abcdef0123456789'

process.env.ARK_API_KEY = 'DECOY_ARK_ENV_KEY_999999'
process.env.VOLCENGINE_API_KEY = 'DECOY_VOLC_ENV_KEY_888888'
process.env.MOONSHOT_API_KEY = 'DECOY_MOONSHOT_ENV_KEY_777777'
process.env.KIMI_API_KEY = 'DECOY_KIMI_ENV_KEY_666666'

function makeFetchStub(records, key, behavior = {}) {
  return async (url, init) => {
    const body = JSON.parse(String(init.body))
    const userMsg = body.messages.find((m) => m.role === 'user')
    const payload = JSON.parse(userMsg.content.map((c) => c.text ?? '').join(''))
    const headers = new Headers(init.headers)
    records.push({
      url: String(url), method: init.method, model: body.model, reasoning_effort: body.reasoning_effort ?? null,
      thinking: body.thinking ?? null, max_tokens: body.max_tokens ?? null, max_completion_tokens: body.max_completion_tokens ?? null,
      hasTools: Object.hasOwn(body, 'tools'), toolsCount: Array.isArray(body.tools) ? body.tools.length : 0, stream: body.stream,
      priorDecisionsCount: payload.priorDecisions.length, subgoal: payload.subgoal,
      candidateIds: payload.candidates.map((c) => c.candidateId),
      authOk: headers.get('authorization') === 'Bearer ' + key,
      extraKeyHeaderCount: [...headers.entries()].filter(([k, v]) => k !== 'authorization' && v.includes(key)).length,
    })
    const n = records.length
    if (behavior.failStatus) {
      return new Response(JSON.stringify({ error: { message: 'secret-provider-body-do-not-leak', type: 'rate_limit_error', code: 'RATE_LIMIT' } }), { status: behavior.failStatus, headers: { 'content-type': 'application/json' } })
    }
    if (behavior.hangOnCall === n) {
      return new Response(new ReadableStream({ start() {} }), { status: 200, headers: { 'content-type': 'text/event-stream' } })
    }
    const defaultCid = payload.subgoal.includes('S2') && payload.candidates[1] ? payload.candidates[1].candidateId : payload.candidates[0].candidateId
    const content = JSON.stringify(behavior.actionFor ? behavior.actionFor(n, payload) : { action: 'choose', candidateId: defaultCid })
    const sseModel = Object.hasOwn(behavior, 'responseModel') ? behavior.responseModel : body.model
    const sse = `data: ${JSON.stringify({ id: 'chatcmpl-offline', object: 'chat.completion.chunk', created: 1700000000, ...(sseModel !== undefined ? { model: sseModel } : {}), choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }] })}\n\n` +
      `data: ${JSON.stringify({ id: 'chatcmpl-offline', object: 'chat.completion.chunk', created: 1700000000, ...(sseModel !== undefined ? { model: sseModel } : {}), choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 50, completion_tokens: 12, total_tokens: 62 } })}\n\n` +
      'data: [DONE]\n\n'
    return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }
}

const main = async () => {
  const records = []
  const out = { scenario, ok: true }
  if (scenario === 'huoshan-three-steps') {
    const r1 = await runIsolatedPilotHost({ dshInstallDir, target: resolveRouteTarget(HS), key: HS_KEY, ledgerDir, fetchImpl: makeFetchStub(records, HS_KEY) })
    const afterFirst = records.length
    const r2 = await runIsolatedPilotHost({ dshInstallDir, target: resolveRouteTarget(HS, { product: 'agent-plan' }), key: HS_KEY, ledgerDir, fetchImpl: makeFetchStub(records, HS_KEY) })
    out.r1 = r1; out.r2 = r2; out.secondRunNewFetchCount = records.length - afterFirst; out.records = records
  } else if (scenario === 'huoshan-agent-plan') {
    out.r1 = await runIsolatedPilotHost({ dshInstallDir, target: resolveRouteTarget(HS, { product: 'agent-plan' }), key: HS_KEY, ledgerDir, fetchImpl: makeFetchStub(records, HS_KEY) })
    out.records = records
  } else if (scenario === 'kimi-three-steps') {
    out.r1 = await runIsolatedPilotHost({ dshInstallDir, target: resolveRouteTarget(KM), key: KM_KEY, ledgerDir, fetchImpl: makeFetchStub(records, KM_KEY) })
    out.records = records
    out.ledgerRaw = fs.readFileSync(ledgerDir + '/ledger.json', 'utf8')
  } else if (scenario === 'zero-retry-429') {
    const target = resolveRouteTarget(HS)
    const r1 = await runIsolatedPilotHost({ dshInstallDir, target, key: HS_KEY, ledgerDir, fetchImpl: makeFetchStub(records, HS_KEY, { failStatus: 429 }) })
    const callsAfter429 = records.length
    const r2 = await runIsolatedPilotHost({ dshInstallDir, target, key: HS_KEY, ledgerDir, fetchImpl: makeFetchStub(records, HS_KEY) })
    out.r1 = r1; out.r2 = r2; out.callsAfter429 = callsAfter429; out.totalFetchCalls = records.length; out.records = records
  } else if (scenario === 'policy-disabled-midway') {
    out.r1 = await runIsolatedPilotHost({
      dshInstallDir, target: resolveRouteTarget(KM), key: KM_KEY, ledgerDir, fetchImpl: makeFetchStub(records, KM_KEY),
      hooks: { beforeSlot: async (d, ctl) => { if (d.slotIndex === 1) await ctl.updatePolicy({ enabled: false, allowedModels: [] }) } },
    })
    out.records = records
  } else if (scenario === 'policy-disabled-start') {
    out.r1 = await runIsolatedPilotHost({
      dshInstallDir, target: resolveRouteTarget(KM), key: KM_KEY, ledgerDir, fetchImpl: makeFetchStub(records, KM_KEY),
      initialPolicy: { enabled: false, allowedModels: [] },
    })
    out.records = records
  } else if (scenario === 'cancel-keeps-slot') {
    const ac = new AbortController()
    const r1 = await runIsolatedPilotHost({
      dshInstallDir, target: resolveRouteTarget(HS), key: HS_KEY, ledgerDir, fetchImpl: makeFetchStub(records, HS_KEY, { hangOnCall: 2 }),
      signal: ac.signal,
      hooks: { beforeSlot: async (d) => { if (d.slotIndex === 1) setTimeout(() => ac.abort(), 40) } },
    })
    const afterCancelFetch = records.length
    const r2 = await runIsolatedPilotHost({ dshInstallDir, target: resolveRouteTarget(HS), key: HS_KEY, ledgerDir, fetchImpl: makeFetchStub(records, HS_KEY) })
    out.r1 = r1; out.r2 = r2; out.afterCancelFetch = afterCancelFetch; out.records = records
  } else if (scenario === 'model-mismatch') {
    out.r1 = await runIsolatedPilotHost({ dshInstallDir, target: resolveRouteTarget(HS), key: HS_KEY, ledgerDir, fetchImpl: makeFetchStub(records, HS_KEY, { responseModel: 'deepseek-other-returned-model' }) })
  } else if (scenario === 'model-missing') {
    out.r1 = await runIsolatedPilotHost({ dshInstallDir, target: resolveRouteTarget(HS), key: HS_KEY, ledgerDir, fetchImpl: makeFetchStub(records, HS_KEY, { responseModel: undefined }) })
  } else if (scenario === 'missing-key') {
    let code = null
    try { await runIsolatedPilotHost({ dshInstallDir, target: resolveRouteTarget(KM), key: '', ledgerDir, fetchImpl: makeFetchStub(records, KM_KEY) }) }
    catch (e) { code = e?.code ?? 'UNKNOWN' }
    out.errorCode = code; out.fetchCount = records.length; out.ledgerFileCreated = fs.existsSync(ledgerDir + '/ledger.json')
  } else {
    throw new Error('unknown scenario ' + scenario)
  }
  const serialized = JSON.stringify(out)
  out.secretLeaks = {
    huoshanKey: serialized.includes(HS_KEY),
    kimiKey: serialized.includes(KM_KEY),
    envDecoys: /DECOY_(ARK|VOLC|MOONSHOT|KIMI)_ENV_KEY/.test(serialized),
    providerErrorBody: serialized.includes('secret-provider-body-do-not-leak'),
  }
  process.stdout.write('PILOT_TEST_RESULT=' + JSON.stringify(out) + '\n', () => process.exit(0))
}
main().catch((e) => { console.error(e?.stack ?? String(e)); process.exit(1) })
