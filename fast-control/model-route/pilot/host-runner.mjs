// 在隔离的真实 DSH 0.3.0-rc.4 进程中挂载 LlmRuntime、SubagentModelSelectionConfig、官方 dsh-llm-pi-ai 与 02 管理器插件。
// 仅在 ELECTRON_RUN_AS_NODE=1 的 Electron 子进程中运行（用于读取 app.asar 内官方包）；不挂载桌面/工具/子代理/凭据服务。
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { openPilotLedger } from './ledger.mjs'
import { PILOT_LIMITS, PILOT_PERMIT_ID, PILOT_ROUTE_KEYS, buildPiAiProfile, resolveRouteTarget } from './plan.mjs'
import { runPilotSequence } from './pilot.mjs'
import { createSlotEgressGuard } from './egress.mjs'

export class PilotHostError extends Error {
  constructor(code, message = code) {
    super(message)
    this.name = 'PilotHostError'
    this.code = code
  }
}

export async function runIsolatedPilotHost({ dshInstallDir, target, key, ledgerDir, fetchImpl, hooks, initialPolicy, signal }) {
  if (!process.versions.electron || process.type !== undefined) throw new PilotHostError('ELECTRON_NODE_REQUIRED', '须在 ELECTRON_RUN_AS_NODE 纯 Node 模式运行')
  if (typeof dshInstallDir !== 'string' || !path.isAbsolute(dshInstallDir)) throw new PilotHostError('INVALID_DSH_INSTALL')
  const manifest = JSON.parse(fs.readFileSync(path.join(dshInstallDir, 'package.json'), 'utf8'))
  if (manifest.name !== '@deepseek-ai/dsh' || manifest.version !== '0.3.0-rc.4') throw new PilotHostError('DSH_VERSION_MISMATCH', '仅允许隔离 DSH 0.3.0-rc.4')
  if (typeof ledgerDir !== 'string' || !path.isAbsolute(ledgerDir)) throw new PilotHostError('INVALID_LEDGER_DIR')
  if (typeof key !== 'string' || key.length === 0 || key.length > PILOT_LIMITS.maxKeyChars || !/^[\x21-\x7e]+$/.test(key)) {
    throw new PilotHostError('MISSING_OR_INVALID_KEY', '缺少或非法的临时订阅 Key')
  }
  const canonicalTarget = resolveRouteTarget(target?.routeKey, target?.provider === 'huoshan' && target?.product ? { product: target.product } : {})
  if (target.baseURL !== canonicalTarget.baseURL) throw new PilotHostError('INVALID_ROUTE_TARGET')
  const fetchStubbed = typeof fetchImpl === 'function'
  const expectedChatUrl = canonicalTarget.baseURL + '/chat/completions'
  const guard = createSlotEgressGuard({ target: canonicalTarget, fetchImpl })
  const globalFetch = globalThis.fetch

  const requireFromDsh = createRequire(path.join(dshInstallDir, 'package.json'))
  const importDsh = async (spec) => import(pathToFileURL(requireFromDsh.resolve(spec)).href)
  let root, llmFiber, policyFiber, piAiFiber, pluginFiber, consumerFiber, ledger, service, disposeLaunchEnv
  globalThis.fetch = guard.fetch
  try {
    ledger = openPilotLedger({
      ledgerDir, permitId: PILOT_PERMIT_ID, routeKeys: [...PILOT_ROUTE_KEYS],
      maxPerRoute: PILOT_LIMITS.maxPerRoute, maxTotalCalls: PILOT_LIMITS.maxTotalCalls,
    })
    const { Context } = await importDsh('@deepseek-ai/cordis')
    const LlmRuntime = (await importDsh('@deepseek-ai/dsh-llm')).default
    const leMod = await importDsh('@deepseek-ai/dsh-launch-environment')
    const piAiMod = await importDsh('@deepseek-ai/dsh-llm-pi-ai')
    const subPkg = requireFromDsh.resolve('@deepseek-ai/dsh-tool-subagent/package.json')
    const policyMod = await import(pathToFileURL(path.join(path.dirname(subPkg), 'lib', 'model-selection-settings.js')).href)
    const pluginMod = await import(new URL('../plugin.mjs', import.meta.url).href)

    root = new Context()
    // 唯一环境来源：仅含本路线合成 refName 的内存快照，绝不回退 process.env 或凭据库。
    const snapshot = leMod.createLaunchEnvironmentSnapshot([{ source: 'process', values: { [canonicalTarget.refName]: key } }])
    disposeLaunchEnv = root.provide('launchEnvironment', snapshot)

    llmFiber = root.plugin(LlmRuntime)
    await llmFiber
    const polCfg = initialPolicy ?? { enabled: true, allowedModels: [{ provider: canonicalTarget.provider, model: canonicalTarget.model }] }
    policyFiber = root.plugin(policyMod.default, { enabled: polCfg.enabled !== false, allowedModels: polCfg.allowedModels ?? [] })
    await policyFiber
    piAiFiber = root.plugin(piAiMod, { providers: { [canonicalTarget.provider]: buildPiAiProfile(canonicalTarget) } })
    await piAiFiber
    pluginFiber = root.plugin(pluginMod, { dedicatedRequestCounter: () => guard.totalAttempts() })
    await pluginFiber
    consumerFiber = root.plugin({
      name: 'pilot-fast-model-route-consumer',
      inject: ['fastModelRoute'],
      apply(c) { service = c.fastModelRoute },
    })
    await consumerFiber

    const ctl = {
      updatePolicy: async (next) => {
        await policyFiber.update({ enabled: next?.enabled !== false, allowedModels: Array.isArray(next?.allowedModels) ? next.allowedModels : [] })
      },
    }
    const preflightStep = async () => {
      const pol = root.get('subagentModelSelection')
      let routes
      try { routes = pol?.allowedRoutes() } catch { return 'HOST_POLICY_UNKNOWN' }
      if (routes === undefined) return 'HOST_POLICY_DISABLED'
      if (!Array.isArray(routes)) return 'HOST_POLICY_UNKNOWN'
      if (!routes.some((r) => r?.provider === canonicalTarget.provider && r?.model === canonicalTarget.model)) return 'ROUTE_NOT_ALLOWED_BY_POLICY'
      return null
    }
    const wrappedPreflight = async (d) => {
      if (hooks?.beforeSlot) await hooks.beforeSlot(d, ctl)
      if (signal?.aborted) return 'PILOT_SIGNAL_ABORTED'
      return preflightStep(d)
    }
    const seq = await runPilotSequence({
      service, ledger, target: canonicalTarget,
      mainRoute: { provider: 'pilot-main-baseline', model: 'main-model-not-called' },
      preflightStep: wrappedPreflight, slotGate: guard, signal,
    })
    const desktopServicesPresent = ['computerUse', 'cua', 'tools', 'subagents', 'subprocess'].some((k) => Boolean(root.get(k)))
    const httpAttemptsTotal = guard.totalAttempts()
    const confirmedModelResponses = seq.steps.filter((s) => s.verificationState === 'confirmed-response').length
    const realModelTested = !fetchStubbed && confirmedModelResponses > 0
    const modelHitStatus = realModelTested ? 'confirmed'
      : httpAttemptsTotal === 0
        ? (seq.steps.some((s) => s.outcome === 'refused') || /POLICY|ROUTE_NOT_ALLOWED/.test(seq.stopReason) ? 'refused' : (seq.steps.some((s) => s.outcome === 'failed') ? 'failed' : 'not-dispatched'))
        : 'unknown'
    return {
      ...seq,
      modelHitStatus, confirmedModelResponses,
      policySource: 'local-isolated:subagentModelSelection',
      dailyHostPolicyInherited: false,
      mainSessionInvariantEvidence: 'not-applicable-isolated-process',
      policyAllowedRoutes: (() => { try { return (root.get('subagentModelSelection')?.allowedRoutes() ?? []).map((r) => ({ provider: r.provider, model: r.model })) } catch { return [] } })(),
      dshVersion: manifest.version,
      expectedChatUrl,
      httpAttemptsTotal,
      fetchStubbed,
      realModelTested,
      desktopServicesPresent,
      routeCounts: ledger.routeCounts(),
      skips: ledger.skips().map((s) => ({ routeKey: s.routeKey, code: s.code })),
    }
  } finally {
    try { service?.close() } catch {}
    for (const f of [consumerFiber, pluginFiber, piAiFiber, policyFiber, llmFiber]) {
      if (f) { try { await f.dispose() } catch {} }
    }
    if (typeof disposeLaunchEnv === 'function') { try { await disposeLaunchEnv() } catch {} }
    if (ledger) { try { ledger.close() } catch {} }
    globalThis.fetch = globalFetch
    key = ''
  }
}