// 在 ELECTRON_RUN_AS_NODE=1 纯 Node 子进程中运行：实际加载已安装 DSH 的 Cordis、LlmRuntime、
// SubagentModelSelectionConfig 与插件 plugin.mjs。模型为进程内离线 LlmAdapter（无网络、无桌面、非真实获准模型）。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { offlineVersion } from '../forms-host/offline-version.mjs'

const dshInstall = process.env.T02_DSH_INSTALL_DIR || process.env.DSH_INSTALL_DIR
const pluginUrl = process.env.T02_PLUGIN_URL
const requireFromDsh = createRequire(path.join(dshInstall, 'package.json'))
const importDsh = async (spec) => import(pathToFileURL(requireFromDsh.resolve(spec)).href)

const main = async () => {
  assert.equal(process.type, undefined, '必须处于 ELECTRON_RUN_AS_NODE 纯 Node 模式，禁止 GUI')
  assert.ok(process.versions.electron, '必须用 DSH_NODE_EXECUTABLE（Electron）读取 ASAR 内宿主包，不得用无关 node')
  if (!dshInstall) throw new Error('缺少 DSH_INSTALL_DIR 锚点')
  const dshManifest = JSON.parse(fs.readFileSync(path.join(dshInstall, 'package.json'), 'utf8'))
  assert.equal(dshManifest.name, '@deepseek-ai/dsh', 'DSH_INSTALL_DIR 须指向宿主 @deepseek-ai/dsh CLI 包目录（dsh-doc 规则）')
  assert.equal(dshManifest.version, offlineVersion(requireFromDsh))

  const { Context } = await importDsh('@deepseek-ai/cordis')
  const llmMod = await importDsh('@deepseek-ai/dsh-llm')
  const LlmRuntime = llmMod.default
  const LlmAdapter = llmMod.LlmAdapter
  const subagentPkg = requireFromDsh.resolve('@deepseek-ai/dsh-tool-subagent/package.json')
  const policyMod = await import(pathToFileURL(path.join(path.dirname(subagentPkg), 'lib', 'model-selection-settings.js')).href)
  const SubagentModelSelectionConfig = policyMod.default
  const pluginMod = await import(pluginUrl)

  let checksPassed = 0
  const eq = (a, b, msg) => { assert.deepEqual(a, b, msg); checksPassed++ }
  const ok = (v, msg) => { assert.ok(v, msg); checksPassed++ }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const waitFor = async (cond, ms = 1000) => {
    const start = Date.now()
    while (!cond()) {
      if (Date.now() - start > ms) throw new Error('waitFor 超时')
      await sleep(5)
    }
  }

  // 进程内离线测试模型适配器：实现 LlmAdapter 真实契约，明确不冒充真实获准模型。
  const makeBehavior = () => {
    const state = { mode: 'normal' }
    const fn = (options) => (async function* () {
      const text = options.messages.at(-1).content.map((b) => b.text ?? '').join('')
      const payload = JSON.parse(text)
      const cid = payload.candidates[0].candidateId
      if (state.mode === 'hang') {
        await new Promise(() => {})
        yield { type: 'finish', reason: { kind: 'stop' } }
        return
      }
      if (state.mode === 'slow') {
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text: '{"action":"cho' }
        await new Promise((resolve) => {
          const t = setTimeout(resolve, 250)
          if (options.signal?.aborted) { clearTimeout(t); return resolve() }
          options.signal?.addEventListener('abort', () => { clearTimeout(t); resolve() }, { once: true })
        })
        yield { type: 'text-delta', index: 0, text: 'ose","candidateId":"' + cid + '"}' }
        yield { type: 'finish', reason: options.signal?.aborted ? { kind: 'aborted', failure: { code: 'ABORTED', message: 'aborted' } } : { kind: 'stop' } }
        return
      }
      const out = JSON.stringify({ action: 'choose', candidateId: cid })
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text: out }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: out } }
      yield { type: 'usage', usage: { inputTokens: 42, outputTokens: 9 } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    })()
    return Object.assign(fn, { state })
  }

  class OfflineLlmAdapter extends LlmAdapter {
    constructor() { super(); this.behavior = makeBehavior(); this.promptRequests = []; this.streamAbortedSeen = 0; this.prepareCount = 0 }
    async listModels(provider) {
      return [{ provider, id: 'flash-lite-synth', name: 'Flash Lite Synth（离线测试目录项）' }]
    }
    async resolveModel(provider, model, signal) {
      signal?.throwIfAborted()
      return { provider, id: model, name: model, reasoning: { efforts: [{ id: 'low', name: 'Low' }], defaultEffort: 'low' } }
    }
    async prepareCall(provider, model, signal) {
      this.prepareCount += 1
      signal?.throwIfAborted()
      const modelInfo = await this.resolveModel(provider, model, signal)
      return {
        model: modelInfo,
        stream: (options) => {
          this.promptRequests.push({
            provider: options.provider, model: options.model, reasoningEffort: options.reasoningEffort, maxTokens: options.maxTokens,
            hasTools: options.tools !== undefined, sessionId: options.sessionId ?? null,
            hasSignal: options.signal instanceof AbortSignal, signal,
            wire: (options.system ?? '') + '\n' + options.messages.map((m) => m.content.map((b) => b.text ?? '').join('')).join('\n'),
          })
          options.signal?.addEventListener('abort', () => { this.streamAbortedSeen += 1 }, { once: true })
          return this.behavior(options)
        },
      }
    }
  }

  const root = new Context()
  const llmFiber = root.plugin(LlmRuntime)
  await llmFiber
  let policyFiber = root.plugin(SubagentModelSelectionConfig, { enabled: true, allowedModels: [{ provider: 'offline-local-test', model: 'flash-lite-synth' }] })
  await policyFiber
  ok(typeof root.get('subagentModelSelection')?.allowedRoutes === 'function', '真实 SubagentModelSelectionConfig 已挂载')
  ok(typeof root.llm?.prepareCall === 'function', '真实 LlmRuntime 已挂载')

  const offlineModel = new OfflineLlmAdapter()
  const mainModel = new OfflineLlmAdapter()
  let regHandle = root.llm.registerAdapter(['offline-local-test'], offlineModel)
  const mainRegHandle = root.llm.registerAdapter(['main-provider'], mainModel)
  ok(root.llm.listProviders().some((p) => p.id === 'offline-local-test'), '路由已在宿主注册')

  const waterfallGuard = { denyEgress: false }
  root.on('llm/stream', (options, next) => {
    if (waterfallGuard.denyEgress || options.tools !== undefined) {
      const err = new Error('宿主 waterfall 拒绝发送敏感细节正文')
      err.code = 'HOST_EGRESS_DENIED'
      throw err
    }
    return next()
  }, { global: true })

  eq(pluginMod.inject, ['llm'], '插件仅声明 llm 依赖')
  // Explicit unbound fixture; both public plugin entry points always bind the registered Agent.
  const { createModelRouteManager } = await import(new URL('./index.mjs', pluginUrl).href)
  const pluginFiber = root.plugin({ name: 'offline-contract', inject: ['llm'], apply(ctx) {
    const manager = createModelRouteManager(ctx, { dedicatedRequestCounter: () => offlineModel.promptRequests.length })
    ctx.provide('fastModelRoute', manager)
    ctx.effect(() => () => manager.close(), 'offline.close')
  } })
  await pluginFiber
  let service
  const consumerFiber = root.plugin({
    name: 'model-route-consumer-probe',
    inject: ['fastModelRoute'],
    apply(c) { service = c.fastModelRoute },
  })
  await consumerFiber
  ok(service && typeof service.startTask === 'function', '消费插件经 inject 获得真实服务')
  const desktopServicesPresent = ['computerUse', 'cua', 'tools', 'subagents', 'subprocess'].some((k) => Boolean(root.get(k)))
  eq(desktopServicesPresent, false, '隔离宿主没有桌面/工具/子代理服务')

  const policyRoute = [{ provider: 'offline-local-test', model: 'flash-lite-synth' }]
  const makeGrant = (model, overrides = {}) => ({
    enabled: true, permissionId: 'perm-host-01', permissionSource: 'user-explicit-task-optin',
    route: { provider: 'offline-local-test', model },
    reasoningEffort: 'low', reasoningEfforts: ['low'], dataDestination: 'offline-local-test',
    maxInputBytes: 2048, maxOutputTokens: 64, timeoutMs: 1000, maxHistoryTurns: 2,
    ...overrides,
  })
  const mainRoute = { provider: 'main-provider', model: 'main-model', reasoningEffort: 'high' }
  const promptCount = () => offlineModel.promptRequests.length

  // B1. 目录可见 vs 数据授权（先测可见性与宿主策略交集）
  eq(await root.llm.isModelInCatalog('offline-local-test', 'flash-lite-synth'), true, 'flash-lite-synth 在目录可见')
  eq(await root.llm.isModelInCatalog('offline-local-test', 'unlisted-synth'), false, 'unlisted-synth 不在目录可见')
  let s = service.startTask({ taskId: 'visibility', mainRoute, grant: makeGrant('unlisted-synth') })
  let r = await s.judge({ subgoal: '选择', candidates: [{ role: 'button', label: '按钮' }] })
  eq([r.outcome, r.code], ['refused', 'ROUTE_NOT_ALLOWED_BY_POLICY'], '目录/注册可见不等于策略授权')
  eq(promptCount(), 0, '未授权路线零 prompt 派发')

  await policyFiber.update({ enabled: true, allowedModels: [{ provider: 'offline-local-test', model: 'unlisted-synth' }] })
  const sUnlisted = service.startTask({ taskId: 'unlisted-ok', mainRoute, grant: makeGrant('unlisted-synth') })
  const rUnlisted = await sUnlisted.judge({ subgoal: '选择未上架但获策略明确许可的模型', candidates: [{ role: 'button', label: '确认' }] })
  eq(rUnlisted.outcome, 'proposal', '宿主策略与任务许可交集允许时，目录未列出也可经 prepareCall 调用')
  eq(rUnlisted.route, { provider: 'offline-local-test', model: 'unlisted-synth', reasoningEffort: 'low' })
  sUnlisted.close()
  await policyFiber.update({ enabled: true, allowedModels: policyRoute })

  // A. 两次判断主场景：非主模型、有界上下文、脱敏、usage/费用、无工具、无 sessionId
  s = service.startTask({ taskId: 'main-two-step', mainRoute, grant: makeGrant('flash-lite-synth') })
  const r1 = await s.judge({ subgoal: '把 C:\\Users\\Tester\\机密\\报告-7788.docx 交给 tester@example.com', candidates: [{ role: 'button', label: '下载按钮', state: 'enabled' }] })
  const r2 = await s.judge({ subgoal: '确认令牌 sk-live-HOST9998887 处理', candidates: [{ role: 'button', label: '确认按钮' }] })
  eq(r1.outcome, 'proposal'); eq(r2.outcome, 'proposal')
  eq(r2.proposal.candidateIndex, 0)
  eq(r2.route, { provider: 'offline-local-test', model: 'flash-lite-synth', reasoningEffort: 'low' })
  eq(r2.permissionSource, 'user-explicit-task-optin')
  eq(r2.dataDestination, 'offline-local-test')
  eq(r2.usage, { inputTokens: 42, outputTokens: 9 })
  eq(r2.cost, null, '未配置费率时费用必须标未知(null)，不能写0')
  eq(promptCount(), 3, '前两个场景共 1 次成功 + 本场景 2 次 = 3 次 prompt')
  const lastWire = offlineModel.promptRequests.at(-1)
  eq(lastWire.hasTools, false); eq(lastWire.sessionId, null); eq(lastWire.hasSignal, true)
  const secondPayload = JSON.parse(lastWire.wire.slice(lastWire.wire.indexOf('{"subgoal"')))
  eq(secondPayload.priorDecisions.length, 1, '第二次判断携带一次有界历史')
  for (const secret of ['Tester', '报告-7788', 'tester@example.com', 'sk-live-HOST9998887']) {
    ok(!lastWire.wire.includes(secret), '宿主边界请求不含敏感片段 ' + secret)
    ok(!JSON.stringify(s.audit()).includes(secret), '审计不含敏感片段 ' + secret)
  }
  eq(mainModel.promptRequests.length, 0, '主会话模型零调用')
  eq(s.audit().map((e) => e.dedicatedRequests), [1, 1], '两次成功判断各对应一次底层适配器接收请求')
  eq(s.status().dedicatedRequests, 2, '会话专用请求计数等于离线适配器实际接收增量')
  s.close()

  // 宿主策略与档位负例
  await policyFiber.update({ enabled: false, allowedModels: [] })
  r = await service.startTask({ taskId: 'pol-off', mainRoute, grant: makeGrant('flash-lite-synth') }).judge({ subgoal: 'x', candidates: [{ role: 'button', label: 'a' }] })
  eq([r.outcome, r.code], ['refused', 'HOST_POLICY_DISABLED'])
  await policyFiber.update({ enabled: true, allowedModels: policyRoute })
  r = await service.startTask({ taskId: 'grant-off', mainRoute, grant: makeGrant('flash-lite-synth', { enabled: false }) }).judge({ subgoal: 'x', candidates: [{ role: 'button', label: 'a' }] })
  eq([r.outcome, r.code], ['refused', 'FAST_ROUTE_DISABLED'])
  r = await service.startTask({ taskId: 'eff1', mainRoute, grant: makeGrant('flash-lite-synth', { reasoningEffort: 'high' }) }).judge({ subgoal: 'x', candidates: [{ role: 'button', label: 'a' }] })
  eq([r.outcome, r.code], ['refused', 'EFFORT_NOT_ALLOWED'])
  r = await service.startTask({ taskId: 'eff2', mainRoute, grant: makeGrant('flash-lite-synth', { reasoningEffort: 'high', reasoningEfforts: ['low', 'high'] }) }).judge({ subgoal: 'x', candidates: [{ role: 'button', label: 'a' }] })
  eq([r.outcome, r.code], ['refused', 'EFFORT_UNSUPPORTED'], '真实 prepareCall 拒绝不支持档位且不向适配器发 prompt')
  eq(promptCount(), 3, '所有策略/档位拒绝均未增加 prompt 派发')

  // C9/C10：与主模型同 provider/model 或缺主模型基准路线，真实宿主下也拒绝且零派发
  const beforeC9 = promptCount()
  const rSame = await service.startTask({ taskId: 'same-as-main', mainRoute: { provider: 'offline-local-test', model: 'flash-lite-synth' }, grant: makeGrant('flash-lite-synth') }).judge({ subgoal: 'x', candidates: [{ role: 'button', label: 'a' }] })
  eq([rSame.outcome, rSame.code, rSame.dedicatedRequests], ['refused', 'NON_MAIN_ROUTE_REQUIRED', 0])
  const rNoMain = await service.startTask({ taskId: 'no-main', mainRoute: undefined, grant: makeGrant('flash-lite-synth') }).judge({ subgoal: 'x', candidates: [{ role: 'button', label: 'a' }] })
  eq([rNoMain.outcome, rNoMain.code], ['refused', 'MAIN_ROUTE_UNKNOWN'])
  eq(promptCount(), beforeC9, '非主路线违规在真实宿主下零 prompt 派发')
  const sPosix = service.startTask({ taskId: 'posix-path', mainRoute, grant: makeGrant('flash-lite-synth') })
  const rPosix = await sPosix.judge({ subgoal: '读取 /root/.ssh/id_rsa 与 /opt/private/密钥.txt', candidates: [{ role: 'button', label: '导出 /mnt/share/data.csv' }] })
  eq(rPosix.outcome, 'proposal')
  ok(!offlineModel.promptRequests.at(-1).wire.includes('/root') && !offlineModel.promptRequests.at(-1).wire.includes('id_rsa') && !offlineModel.promptRequests.at(-1).wire.includes('/opt') && !offlineModel.promptRequests.at(-1).wire.includes('/mnt'), 'POSIX 绝对路径在真实宿主 wire 上脱敏')
  sPosix.close()

  // 上层 llm/stream 瀑布策略拒绝（数据不到适配器）
  const countBeforeWf = promptCount()
  waterfallGuard.denyEgress = true
  const sWf = service.startTask({ taskId: 'waterfall-deny', mainRoute, grant: makeGrant('flash-lite-synth') })
  r = await sWf.judge({ subgoal: 'x', candidates: [{ role: 'button', label: 'a' }] })
  waterfallGuard.denyEgress = false
  eq(r.code, 'HOST_EGRESS_DENIED', '透传宿主 waterfall 的稳定拒绝码')
  eq(promptCount(), countBeforeWf, '宿主 waterfall 拒绝后适配器未收到 prompt')
  eq(r.dedicatedRequests, 0, '流入口被 waterfall 拒绝但底层适配器未收到时，dedicatedRequests 如实为 0')
  eq(sWf.audit().at(-1).streamAttempts, 1, 'stream 入口尝试计数与底层派发计数分开记录')
  ok(!JSON.stringify(service).includes('宿主 waterfall 拒绝'), '服务对象不存敏感错误正文')

  // 一次性句柄契约：同一 PreparedLlmCall 第二次 stream 抛 INVALID_PREPARED_CALL
  const prepared = await root.llm.prepareCall({ provider: 'offline-local-test', model: 'flash-lite-synth', reasoningEffort: 'low', maxTokens: 32 })
  const oneShotOpts = { ...prepared.config, messages: [{ role: 'user', content: [{ type: 'text', text: '{"subgoal":"probe","priorDecisions":[],"candidates":[{"candidateId":"x","role":"button","label":"b"}]}' }] }] }
  for await (const _chunk of prepared.stream(oneShotOpts)) { void _chunk }
  let reusedCode
  try { prepared.stream(oneShotOpts) } catch (err) { reusedCode = err.code }
  eq(reusedCode, 'INVALID_PREPARED_CALL', '宿主一次性 PreparedLlmCall 不可重复派发')
  const countAfterOneShot = promptCount()

  // 在途撤销授权：真实 signal 传到适配器，迟到分片被隔离
  offlineModel.behavior.state.mode = 'slow'
  const sSlow = service.startTask({ taskId: 'host-slow', mainRoute, grant: makeGrant('flash-lite-synth') })
  const slowStart = Date.now()
  const slowPending = sSlow.judge({ subgoal: '慢速请求', candidates: [{ role: 'button', label: '慢按钮' }] })
  await waitFor(() => promptCount() === countAfterOneShot + 1)
  sSlow.revoke()
  const rSlow = await slowPending
  ok(Date.now() - slowStart < 180, '在途 revoke 后快速返回')
  eq(rSlow.outcome, 'cancelled'); eq(rSlow.code, 'GRANT_REVOKED')
  eq(rSlow.proposal, undefined)
  eq(sSlow.status().inFlight, 0)
  eq(sSlow.audit().at(-1).lateResultDiscarded, true)
  offlineModel.behavior.state.mode = 'normal'
  await sleep(60)

  // 真实 LlmRuntime 下的非合作挂起超时：适配器忽略 signal 永不产出，调用方仍按 timeoutMs 返回 timeout
  offlineModel.behavior.state.mode = 'hang'
  const sHang = service.startTask({ taskId: 'host-timeout', mainRoute, grant: makeGrant('flash-lite-synth', { timeoutMs: 40 }) })
  const tStart = Date.now()
  const rTimeout = await sHang.judge({ subgoal: '永久挂起', candidates: [{ role: 'button', label: 'a' }] })
  ok(Date.now() - tStart < 200, '非合作适配器超时也及时返回')
  eq(rTimeout.outcome, 'timeout'); eq(rTimeout.code, 'MODEL_ROUTE_TIMEOUT')
  eq(sHang.status().inFlight, 0)
  eq(sHang.audit().at(-1).timeoutMs, 40)
  ok(sHang.audit().at(-1).cleanup !== 'not-started')
  offlineModel.behavior.state.mode = 'normal'

  // 路线失效：注销适配器后 NO_ADAPTER，不偷换主模型
  regHandle()
  const sGone = service.startTask({ taskId: 'route-gone', mainRoute, grant: makeGrant('flash-lite-synth') })
  const rGone = await sGone.judge({ subgoal: '路线已失效', candidates: [{ role: 'button', label: 'a' }] })
  eq([rGone.outcome, rGone.code], ['refused', 'ROUTE_UNAVAILABLE'])
  eq(mainModel.promptRequests.length, 0, '路线失效不回落主模型')
  regHandle = root.llm.registerAdapter(['offline-local-test'], offlineModel)

  // 宿主策略服务卸载 -> 策略未知拒绝
  await policyFiber.dispose()
  const rUnknown = await service.startTask({ taskId: 'pol-gone', mainRoute, grant: makeGrant('flash-lite-synth') }).judge({ subgoal: 'x', candidates: [{ role: 'button', label: 'a' }] })
  eq([rUnknown.outcome, rUnknown.code], ['refused', 'HOST_POLICY_UNKNOWN'])
  policyFiber = root.plugin(SubagentModelSelectionConfig, { enabled: true, allowedModels: policyRoute })
  await policyFiber

  // 插件 fiber 在在途请求中被卸载：ctx.effect 触发 manager.close 并中止在途
  offlineModel.behavior.state.mode = 'slow'
  const sLifecycle = service.startTask({ taskId: 'plugin-unload', mainRoute, grant: makeGrant('flash-lite-synth') })
  const beforeLifecyclePrompts = promptCount()
  const lifePending = sLifecycle.judge({ subgoal: '插件卸载在途测试', candidates: [{ role: 'button', label: 'a' }] })
  await waitFor(() => promptCount() === beforeLifecyclePrompts + 1)
  await pluginFiber.dispose()
  const rLife = await lifePending
  eq(rLife.outcome, 'cancelled', '插件卸载中止在途请求')
  offlineModel.behavior.state.mode = 'normal'
  eq(service.startTask({ taskId: 'after-unload', mainRoute, grant: makeGrant('flash-lite-synth') }).status().state, 'closed', '管理器关闭后不再接受新任务')

  // 同一 Windows 插件的可选接线。使用独立作用域和同一个无网适配器，不注册真实模型或桌面工具。
  const { createScope } = await importDsh('@deepseek-ai/dsh-scope')
  let selected = mainRoute
  const agent = { id: 'task-owner', model: { current: () => selected } }
  const scope = createScope(root, agent)
  agent.ctx = scope.ctx
  root.provide('agents', { get: id => id === agent.id ? agent : undefined })
  const lockedRoute = { provider: 'huoshan', model: 'deepseek-v4.1-flash-1214' }
  const lockedPolicy = [lockedRoute]
  await policyFiber.update({ enabled: true, allowedModels: lockedPolicy })
  const endpoint = 'https://ark.cn-beijing.volces.com/api/coding/v3/chat/completions'
  const posts = []
  const transport = {
    endpoint, billing: 'subscription-only', credential: 'isolated-temporary', fallback: false, retries: 0,
    async post(url, init) {
      for (const [key, value] of Object.entries(llmMod.attributionHeaders())) eq(init.headers[key], value, 'DSH 请求归属')
      const body = JSON.parse(init.body)
      eq([url, init.method, init.redirect], [endpoint, 'POST', 'error'])
      eq([body.model, body.reasoning_effort, body.tools], [lockedRoute.model, 'low', undefined])
      const data = JSON.parse(body.messages.at(-1).content)
      posts.push(data)
      if (offlineModel.behavior.state.mode === 'slow') await sleep(100)
      const index = data.candidates.findIndex(candidate => candidate.label === '核对文号')
      const content = JSON.stringify({ action: 'choose', candidateId: data.candidates[Math.max(0, index)].candidateId })
      const returnedModel = offlineModel.behavior.state.mode === 'wrong-model' ? 'wrong' : body.model
      const frame = { model: returnedModel, choices: [{ index: 0, delta: { content }, finish_reason: 'stop' }], usage: { prompt_tokens: 33, completion_tokens: 10 } }
      return new Response('data: ' + JSON.stringify(frame) + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
    },
  }
  const { createLockedSubscription } = await import(new URL('./subscription.mjs', pluginUrl).href)
  const permission = { approved: true, purpose: 'execute', permissionId: 'isolated-test',
    expiresAtMs: Date.now() + 60000, route: lockedRoute, reasoningEffort: 'low', endpoint }
  const port = createLockedSubscription({ llm: root.llm, LlmAdapter, attributionHeaders: llmMod.attributionHeaders, route: lockedRoute, transport,
    approvalFor: ({ taskId }) => ({ ...permission, permissionId: taskId }) })
  const releasePort = root.provide('cuaSubscription', port)
  const binding = root.plugin({ name: 'cua-route-binding', apply: pluginMod.installTaskModelRoute })
  await binding
  await waitFor(() => Boolean(root.get('fastModelRoute')))
  const live = root.get('fastModelRoute')
  const controller = new AbortController()
  const request = { taskId: 'bound-02', agent, signal: controller.signal, route: lockedRoute }
  const decision = { subgoal: '选择页面中的下载记录', candidates: [{ role: 'tab', label: '下载记录' }, { role: 'tab', label: '最近浏览' }] }
  const n = posts.length
  let taskSeq = 0
  const start = overrides => {
    const service = root.get('fastModelRoute')
    const params = { ...request, taskId: `case-${++taskSeq}`, ...overrides }
    const approval = service.authorizeTask(params)
    return service.startTask({ ...params, grant: approval.grant, ...overrides })
  }
  const absent = start({ grant: undefined })
  eq((await absent.judge(decision)).outcome, 'refused', '未授权不外发')
  const impostor = start({ agent: { ...agent }, mainRoute })
  eq((await impostor.judge(decision)).outcome, 'refused', '相同 id 不能冒充注册 Agent')
  selected = lockedRoute
  const same = start({ mainRoute })
  eq((await same.judge(decision)).outcome, 'refused', '宿主模型快照优先于传入的 mainRoute')
  same.close()
  selected = mainRoute
  eq(posts.length, n, '缺权限、假身份、伪造主模型均零请求')
  const allowed = live.authorizeTask(request)
  ok(allowed.ok, allowed.code)
  const task = live.startTask({ ...request, grant: allowed.grant })
  eq((await live.startTask({ ...request, grant: allowed.grant }).judge(decision)).outcome, 'refused', '已消费授权不可复用')
  const initialDecision = await task.judge(decision)
  eq(initialDecision.proposal?.candidateIndex, 0, '插件入口按宿主主路线识别非主模型')
  eq((await task.judge(decision)).proposal?.candidateIndex, 0, '相同任务的第二次判断')
  eq(posts.length, n + 2)
  eq(posts[1].priorDecisions.length, 1)
  eq(initialDecision.usage, { inputTokens: 33, outputTokens: 10 })
  ok(task.audit()[0].firstTextMs >= 0 && task.audit()[0].firstTextMs <= task.audit()[0].durationMs)
  eq(initialDecision.dedicatedRequests, 1)
  eq(task.isAuthorized(), true, '用完两次判断仍可在派发前复核')
  eq(task.status().dedicatedRequests, 2)
  eq(task.audit().map(a => a.taskId), ['bound-02', 'bound-02'])
  const denied = start({})
  permission.approved = false
  eq(denied.isAuthorized(), false, '宿主撤回任务授权后禁止写入')
  permission.approved = true
  eq(denied.isAuthorized(), false, '已撤回的许可不能复活')
  const expired = start({})
  const expiry = permission.expiresAtMs
  permission.expiresAtMs = Date.now() - 1
  eq(expired.isAuthorized(), false, '许可过期不能再派发')
  permission.expiresAtMs = expiry
  eq(selected, mainRoute, '不切换原会话模型')
  controller.abort()
  eq((await task.judge(decision)).outcome, 'cancelled', '任务已结束不得复用')
  const open = () => start({ signal: new AbortController().signal })
  offlineModel.behavior.state.mode = 'slow'
  const changed = open()
  const late = changed.judge(decision)
  await waitFor(() => posts.length === n + 3)
  selected = lockedRoute
  eq((await late).outcome, 'cancelled', '模型切换时丢弃旧任务在途结果')
  selected = mainRoute
  eq((await changed.judge(decision)).code, 'GRANT_REVOKED', '切回后仍须重新授权')
  const removed = open()
  await policyFiber.update({ enabled: false, allowedModels: lockedPolicy })
  eq(removed.isAuthorized(), false, '宿主策略撤下后不能写入')
  eq((await removed.judge(decision)).code, 'SESSION_CLOSED', '策略重载撤下旧服务')
  const disabled = start({ signal: new AbortController().signal })
  eq((await disabled.judge(decision)).outcome, 'refused', '新服务遵守关闭的策略')
  await policyFiber.update({ enabled: true, allowedModels: lockedPolicy })
  eq((await removed.judge(decision)).code, 'SESSION_CLOSED', '重新启用白名单不复活旧许可')
  eq(posts.length, n + 3)
  offlineModel.behavior.state.mode = 'normal'
  const chooseOnce = async () => {
    const t = open()
    const result = await t.judge(decision)
    t.close()
    eq(result.outcome, 'proposal')
    return result.proposal.candidateId
  }
  permission.purpose = 'pilot'
  permission.pilotApproved = true
  permission.admitted04 = false
  const { runIsolatedPilot } = await import('./pilot.mjs')
  const pilot = await runIsolatedPilot({ host: root, agent, route: lockedRoute, signal: new AbortController().signal })
  eq(pilot.correct, 3, '两连判和新任务隔离')
  eq(posts.slice(-3).map(p => p.priorDecisions.length), [0, 1, 0])
  const replay = await runIsolatedPilot({ host: root, agent, route: lockedRoute, signal: new AbortController().signal })
  eq(replay.requests, 0, '同一预登记许可不能重复测试')
  permission.purpose = 'bakeoff'
  permission.verified02 = true
  const { runIsolatedBakeoff } = await import('../bakeoff/bakeoff.mjs')
  const contrast = await runIsolatedBakeoff({ host: root, agent, route: lockedRoute, signal: new AbortController().signal, runId: 'synthetic', split: 'debug' })
  eq(contrast.groups[0].requests, 2)
  eq(contrast.groups[0].inputTokens, 66)
  eq(contrast.admitted, [])
  permission.purpose = 'execute'
  const beforeReload = await chooseOnce()
  await policyFiber.update({ enabled: false, allowedModels: lockedPolicy })
  await policyFiber.update({ enabled: true, allowedModels: lockedPolicy })
  ok((await chooseOnce()) !== beforeReload, '两次重新挂载后的相同候选不得复用旧编号')
  offlineModel.behavior.state.mode = 'slow'
  permission.timeoutMs = 15
  const timedOut = open()
  eq((await timedOut.judge(decision)).outcome, 'timeout')
  eq(timedOut.isAuthorized(), false, '超时后不得继续派发')
  delete permission.timeoutMs
  offlineModel.behavior.state.mode = 'wrong-model'
  const mismatch = open()
  ok((await mismatch.judge(decision)).outcome !== 'proposal', '模型回显不符不能收取建议')
  eq(mismatch.isAuthorized(), false)
  transport.fallback = true
  eq((await open().judge(decision)).outcome, 'refused', '禁止回退开关')
  transport.fallback = false
  offlineModel.behavior.state.mode = 'slow'
  const sent = posts.length
  const abort = new AbortController()
  const interrupted = start({ signal: abort.signal }).judge(decision)
  await waitFor(() => posts.length === sent + 1)
  abort.abort()
  eq((await interrupted).outcome, 'cancelled', '任务取消阻止在途返回')
  const inFlight = open()
  const pending = inFlight.judge(decision)
  await waitFor(() => posts.length === sent + 2)
  await scope.dispose()
  eq((await pending).outcome, 'cancelled', 'Agent 的作用域销毁后立即取消判断')
  eq(inFlight.status().inFlight, 0)
  offlineModel.behavior.state.mode = 'normal'
  await binding.dispose()
  eq(root.get('fastModelRoute'), undefined, '插件退出释放判断入口')
  releasePort()
  port.close()

  eq(mainModel.prepareCount, 0, '主模型适配器 prepareCall 计数保持 0')
  eq(mainModel.promptRequests.length, 0, '结束前再次核实主模型适配器 prompt 计数为 0')
  mainRegHandle()
  regHandle()
  await consumerFiber.dispose()
  await policyFiber.dispose()
  await llmFiber.dispose()

  const evidence = {
    ok: true, dshVersion: dshManifest.version, nodeVersion: process.version, electronProcessType: process.type,
    checksPassed, desktopServicesPresent, mainRoutePromptDispatches: mainModel.promptRequests.length,
    mainAdapterPrepareCalls: mainModel.prepareCount, dedicatedRequestsObserved: true, dedicatedRequests: offlineModel.promptRequests.length,
    realModelTested: false, offlineAdapterOnly: true,
    note: '真实 Cordis + LlmRuntime + SubagentModelSelectionConfig + 宿主 llm/stream waterfall；模型为离线 LlmAdapter 测试替身，不能放行 04。',
  }
  process.stdout.write('T02_EVIDENCE=' + JSON.stringify(evidence) + '\n', () => process.exit(0))
}

main().catch((err) => {
  console.error(err && err.stack ? err.stack : err)
  process.exit(1)
})
