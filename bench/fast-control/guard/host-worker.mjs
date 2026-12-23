// 05 批内接管保护：在真实 DSH 宿主（Cordis + ToolsService + NodePtcRuntime + PtcToolRegistry + installCua）下，
// 由原 Agent 公开 ctx.tools.execute 驱动 run_code -> tools.cua，配合真实 NativeClient 与 C# BatchGuard 探针做组件集成核验。
// 本进程须以 ELECTRON_RUN_AS_NODE=1 启动；不使用真实桌面/真实模型/真实人类介入，证据如实标 offline-real-component。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'
import { createProbeRouter } from './probe-router.mjs'

const outFile = process.env.T05_OUT_FILE
const worktree = process.env.T05_WORKTREE || process.cwd()
const finish = (obj, code) => { fs.writeFileSync(outFile, JSON.stringify(obj), 'utf8'); process.exit(code) }

let router, bundleDir
try {
  if (process.type !== undefined) throw new Error('host-worker 必须在 ELECTRON_RUN_AS_NODE 纯 Node 模式运行')
  const dshInstall = process.env.DSH_INSTALL_DIR
  if (!dshInstall) throw new Error('缺少 DSH_INSTALL_DIR 环境锚点，拒绝猜测本地安装路径')
  const dshManifest = JSON.parse(fs.readFileSync(path.join(dshInstall, 'package.json'), 'utf8'))
  if (dshManifest.name !== '@deepseek-ai/dsh') throw new Error('DSH_INSTALL_DIR 须指向 @deepseek-ai/dsh 包目录，当前: ' + dshManifest.name)
  const requireFromDsh = createRequire(path.join(dshInstall, 'package.json'))
  const importDsh = async spec => import(pathToFileURL(requireFromDsh.resolve(spec)).href)
  const dotnetRoot = process.env.DOTNET_ROOT || path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'dotnet')
  const dotnetLocal = path.join(dotnetRoot, 'dotnet.exe')
  const dotnet = fs.existsSync(dotnetLocal) ? dotnetLocal : 'dotnet'
  const dll = path.join(worktree, 'upstream/computer-use/cua-windows/native/.build/Protocol.Tests/bin/Debug/net10.0-windows10.0.19041/Protocol.Tests.dll')
  if (!fs.existsSync(dll)) throw new Error('缺少已编译 Protocol.Tests.dll: ' + dll)

  let esbuild
  // 只读复用既有 esbuild：优先环境锚点与工作树自身依赖，其次从 git common dir 推导共享检出 node_modules，绝不联网安装。
  const esbuildBases = []
  if (process.env.T05_ESBUILD_BASE) esbuildBases.push(process.env.T05_ESBUILD_BASE)
  esbuildBases.push(path.join(worktree, 'package.json'))
  try {
    const gitCommon = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: worktree, encoding: 'utf8', windowsHide: true }).trim()
    const gitDir = path.resolve(gitCommon)
    const sharedRoot = path.basename(gitDir) === '.git' ? path.dirname(gitDir) : path.resolve(gitDir, '..')
    esbuildBases.push(path.join(sharedRoot, 'package.json'))
  } catch {}
  for (const base of esbuildBases) {
    try { esbuild = createRequire(base)('esbuild'); break } catch {}
  }
  if (!esbuild) throw new Error('找不到既有 esbuild（可设 T05_ESBUILD_BASE 指向含 esbuild 的 package.json 路径），拒绝联网安装')
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), 't05-guard-bundle-'))
  const bundlePath = path.join(bundleDir, 'bundle.mjs')
  await esbuild.build({
    stdin: {
      contents: [
        'export { installBatchGuardBridge } from "./upstream/computer-use/cua-windows/src/batch-guard-bridge.ts";',
        'export { watchWindowActivity } from "./upstream/computer-use/cua-windows/src/recent-activity.ts";',
        'export { Config, productionFastGuardInstallOptions } from "./upstream/computer-use/cua-windows/src/index.ts";',
      ].join('\n'),
      resolveDir: worktree, loader: 'ts',
    },
    outfile: bundlePath, bundle: true, platform: 'node', format: 'esm', target: 'node22',
    plugins: [{
      name: 'host-file-urls',
      setup(b) {
        b.onResolve({ filter: /^(@deepseek-ai\/|zod$)/ }, args => ({ path: pathToFileURL(requireFromDsh.resolve(args.path)).href, external: true }))
      },
    }],
    tsconfigRaw: { compilerOptions: { target: 'es2024', useDefineForClassFields: true } },
    logLevel: 'silent',
  })
  const plusBundle = await import(pathToFileURL(bundlePath).href)
  const { Context } = await importDsh('@deepseek-ai/cordis')
  const { createScope } = await importDsh('@deepseek-ai/dsh-scope')
  const toolsPkg = await importDsh('@deepseek-ai/dsh-tools')
  const ToolsService = toolsPkg.default ?? toolsPkg.ToolsService
  const { PtcToolRegistry } = await importDsh('@deepseek-ai/dsh-tool-registry-ptc')
  const NodePtcRuntime = (await importDsh('@deepseek-ai/dsh-ptc-runtime-node')).default
  const LocalFs = (await importDsh('@deepseek-ai/dsh-fs-local')).default
  const LocalSub = (await importDsh('@deepseek-ai/dsh-subprocess-local')).default
  const ComputerUseRegistry = (await importDsh('@deepseek-ai/dsh-computer-use')).default
  const { installCua, CuaConfig } = await importDsh('@deepseek-ai/dsh-cua')
  const NativeClient = (await importDsh('@deepseek-ai/dsh-cua/native-client')).NativeClient
  const { installFastControlGuard } = await import(pathToFileURL(path.join(worktree, 'fast-control/guard/index.mjs')).href)
  const { checkIndependentReceipts } = await import(pathToFileURL(path.join(worktree, 'fast-control/guard/receipt-check.mjs')).href)

  router = createProbeRouter({ dllPath: dll, dotnetExe: dotnet, env: fs.existsSync(dotnetLocal) ? { DOTNET_ROOT: dotnetRoot } : {} })
  let chanSeq = 0
  const winRuntime = { connect: bounds => router.openChannel('native-' + (++chanSeq)) }

  const root = new Context()
  const InputGapCfg = { show: 'off', activate: { quietForMs: 100, maxWaitMs: 300, events: 'keyboard' }, useSystemInput: { quietForMs: 100, maxWaitMs: 300, events: 'all' } }
  const agentMap = new Map()
  root.provide('systemPrompt', { tools: () => () => {}, section: () => () => {}, getSectionOrder: () => 0 })
  root.provide('sandbox', {})
  root.provide('sandboxPolicy', { defaultMode: undefined, resolve: () => ({ mode: 'danger-full-access', workspaceRoot: worktree }) })
  root.provide('workingDirectory', { ensure: async () => worktree })
  root.provide('agents', { get: id => agentMap.get(id), list: () => [...agentMap.values()], turnBoundaryOf: () => ({ openTurnStartSeq: null }) })

  await root.plugin(ToolsService)
  await root.plugin(LocalFs)
  await root.plugin(LocalSub)
  await root.plugin(NodePtcRuntime, { executionMode: 'per-call', timeoutMs: 25000, maxTimeoutMs: 60000 })
  await root.plugin(ComputerUseRegistry)

  const ptcRegistry = new PtcToolRegistry(root, { name: 'run_code', runtime: root.ptcRuntime, config: { maxParallelSubCalls: 2, maxSubCalls: 128 } })
  root.tools.setRoot(ptcRegistry)

  const sessionLog = []
  const makeAgent = id => {
    const a = { id, session: { id: 'sess-' + id, append: (...x) => sessionLog.push(x), firstLiveSeq: 0, header: { isSeeded: false } } }
    const sc = createScope(root, a)
    a.ctx = sc.ctx
    a._disposeScope = () => sc.dispose()
    agentMap.set(a.id, a)
    return a
  }
  const agent = makeAgent('agent-t05-main')
  const agent2 = makeAgent('agent-t05-peer-agent')

  const AppIdHex = 'b'.repeat(64)
  const cuaConfig = CuaConfig({
    helperPath: 'Z:/offline-unused-helper.exe', agentPreset: false, offerSkill: false, blockSystemInput: true,
    allowedApps: [{ id: AppIdHex, name: 'FixtureB', executablePath: 'C:/fixture/FixtureB.exe' }],
    timeoutMs: 20000, graceMs: 5000, connectTimeoutMs: 10000,
  })
  const watch = plusBundle.watchWindowActivity(root, { inputGap: InputGapCfg, recentActivityWindowMs: 30000, maxDiffNotifications: 50 }, winRuntime)
  const caps = {
    platform: 'windows',
    methods: ['getCapabilities', 'listApps', 'findApps', 'getApp', 'launchApp', 'activate', 'show', 'listWindows', 'getState', 'listActions', 'getActionSchema', 'performAction', 'invoke', 'mouseMove', 'toggleMouse', 'click', 'setValue', 'selectText', 'typeText', 'paste', 'pressKey', 'sendKeyEvent', 'scroll', 'drag', 'screenshot'],
    appLevelAccessibility: false, systemInput: true, keyboard: ['window'], browser: false, coordinateSpace: 'screenshot-pixels',
  }
  const nativeConfig = installCua(root, cuaConfig, {
    helperPath: cuaConfig.helperPath, ...watch,
    getGuidance: () => 'offline test guidance', capabilities: caps, heldInputState: false,
    permissionParameters: (_m, permission) => ({ permission }), disposeNative: async () => {},
  })
  const bridge = plusBundle.installBatchGuardBridge(root, { inputGap: InputGapCfg, maxDiffNotifications: 50 }, nativeConfig, winRuntime)
  const svcOff = installFastControlGuard(root, { enabled: false, nativeBridge: bridge, provideService: false })
  const svcOn = installFastControlGuard(root, { enabled: true, nativeBridge: bridge, provenanceKind: 'offline-real-component', transportLabel: 'real-dsh-host-ptc-cua+nativeclient+csharp-batchguard' })

  const probeControl = new NativeClient(root, nativeConfig, () => winRuntime.connect())
  const probeReq = (method, params = {}) => probeControl.request(method, params, AbortSignal.timeout(8000))
  const snap = () => probeReq('probe:snapshot')
  const clearLedger = () => probeReq('probe:clearLedger')

  // 预先用原 Agent 公开 run_code -> tools.cua 选中 FixtureB（走真实 access.select 预授权与原生连接建立）。
  const setupRes = await root.tools.execute({
    calls: [{ id: 'setup-select-b-1', name: 'run_code', arguments: JSON.stringify({ code: "const r = await tools.cua({ method: 'getApp', params: { selector: 'probeAppB' } }); inspect('GETAPP_OK=' + !!r);" , description: '公开入口选择测试窗口归属应用' }) }],
    agent, signal: AbortSignal.timeout(30000),
  })
  const setupR = setupRes.results[0].result
  if (setupR.isError) throw new Error('公开 getApp 设置失败: ' + JSON.stringify(setupR.error))

  const makeTask = extra => ({
    taskId: 'task-' + Math.random().toString(36).slice(2, 8),
    optIn: { enabled: true, source: 'explicit-task-optin' },
    appHandle: 'appB', windowId: '202', agent,
    steps: [
      { method: 'setValue', params: { elementId: '1/2/101', value: 'VAL_ONE_05' }, verifyContains: 'VAL_ONE_05' },
      { method: 'typeText', params: { text: '_TWO_05' }, verifyContains: '_TWO_05' },
    ],
    busyRetry: { maxRetries: 1, delayMs: 40 },
    ...extra,
  })

  // 确定性门控：等第 1 步独立副作用真实落账后执行外部事件，再释放 waitBeforeSecond 条件文本放行第 2 步。
  const afterStep1Then = (trigger, releaseText = 'GATE_DONE', delayReleaseMs = 60) => {
    let stopped = false
    const promise = (async () => {
      for (let i = 0; i < 400 && !stopped; i++) {
        const s = await snap()
        if (s.deliveries.filter(d => !d.isPeer).length >= 1) {
          await trigger()
          if (releaseText !== null) await probeReq('probe:delayedReady', { delayMs: delayReleaseMs, text: releaseText })
          return
        }
        await new Promise(r => setTimeout(r, 10))
      }
      if (!stopped) throw new Error('未在第 1 步前 4s 内观察到第 1 步独立投递，门控超时')
    })()
    return { promise, stop: () => { stopped = true } }
  }

  const results = []
  const runScenario = async (id, name, fn) => {
    await clearLedger()
    const t0 = Date.now()
    try {
      const details = await fn()
      const post = await snap()
      const leaks = post.guardHasActiveLeases === false ? [] : [{ code: 'GUARD_LEASE_LEAKED_AFTER_SCENARIO' }]
      results.push({ id, name, pass: leaks.length === 0, failures: leaks, durationMs: Date.now() - t0, details })
    } catch (err) {
      results.push({ id, name, pass: false, failures: [{ code: 'SCENARIO_ASSERTION_FAILED', message: String(err && err.stack || err).slice(0, 1200) }], durationMs: Date.now() - t0 })
    }
  }
  const check = (cond, code, info) => { if (!cond) { const e = new Error(code); e.info = info; throw new Error(code + (info ? ': ' + JSON.stringify(info).slice(0, 600) : '')) } }
  const receiptsOk = (report, probe, extra = {}) => {
    const r = checkIndependentReceipts({ report, probe, protectedWindowIds: [202, 203], ...extra })
    check(r.ok, 'INDEPENDENT_RECEIPTS_CHECK_FAILED', r.failures)
    return r.metrics
  }

  await runScenario('S0-default-off', '默认关闭与 Plus 默认配置 fastGuardEnabled=false 零副作用拒绝', async () => {
    const cfgDefault = plusBundle.Config({})
    check(cfgDefault.fastGuardEnabled === false, 'PLUS_DEFAULT_FAST_GUARD_NOT_FALSE', cfgDefault.fastGuardEnabled)
    const prodOpts = plusBundle.productionFastGuardInstallOptions()
    check(prodOpts.enabled === false && prodOpts.nativeBridge == null, 'PRODUCTION_OPTIONS_NOT_HARD_DISABLED', prodOpts)
    // 模拟普通配置误设 fastGuardEnabled:true 时生产入口传入的选项仍硬禁用，且拒绝路径零桥调用、零业务投递。
    const cfgTrueIgnored = plusBundle.Config({ fastGuardEnabled: true })
    check(cfgTrueIgnored.fastGuardEnabled === true && prodOpts.enabled === false, 'PROD_HARD_GATE_NOT_INDEPENDENT_OF_CONFIG', cfgTrueIgnored)
    const svcProd = installFastControlGuard(root, { ...prodOpts, provideService: false })
    const prodRefusal = await svcProd.runTwoStep(makeTask())
    check(prodRefusal.stopReason === 'FAST_GUARD_DISABLED' && prodRefusal.outcome === 'not-executed', 'PROD_SERVICE_NOT_REFUSED', prodRefusal)
    const off = await svcOff.runTwoStep(makeTask())
    const s = await snap()
    check(off.outcome === 'not-executed' && off.stopReason === 'FAST_GUARD_DISABLED', 'DEFAULT_OFF_NOT_REFUSED', { outcome: off.outcome, stop: off.stopReason })
    check(off.businessDispatchedCount === 0 && prodRefusal.businessDispatchedCount === 0 && s.deliveries.length === 0 && s.businessArrivals.length === 0, 'DEFAULT_OFF_SIDE_EFFECT', s.deliveries)
    check(plusBundle && typeof bridge.status === 'function' && s.takeCalls === 0, 'DEFAULT_OFF_PROBE_ACTIVITY_DRAINED', s.takeCalls)
    return { fastGuardEnabledDefault: cfgDefault.fastGuardEnabled, productionEnabledWithConfigTrue: prodOpts.enabled, prodRefusal: prodRefusal.stopReason, offOutcome: off.outcome, offStopReason: off.stopReason, deliveries: s.deliveries.length, serviceProvidedOnEnabled: typeof root.cuaFastGuard?.runTwoStep === 'function' }
  })

  await runScenario('S1-normal-two-step', 'T1 正常批内两步 setValue+typeText 全部核验完成且证据一致', async () => {
    const report = await svcOn.runTwoStep(makeTask())
    const s = await snap()
    check(report.outcome === 'verified-completed' && report.lastVerifiedStep === 2, 'NORMAL_NOT_COMPLETED', { outcome: report.outcome, stop: report.stopReason, steps: report.steps.map(x => ({ step: x.step, att: x.attempts })) })
    check(report.businessDispatchedCount === 2 && report.programDispatchedCount === 2 && report.guardHookCoverageOk === true, 'NORMAL_COUNT_OR_HOOK_COVERAGE', report)
    check(report.guardDisarmed === true && s.guardHasActiveLeases === false, 'NORMAL_GUARD_NOT_DISARMED')
    const m = receiptsOk(report, s)
    const selfEvents = (report.nativeGuardEvents || []).filter(e => e.kind === 'self-dispatch')
    check(selfEvents.length === 2, 'NATIVE_SELF_DISPATCH_NOT_RECORDED', (report.nativeGuardEvents || []).map(e => e.kind))
    return { outcome: report.outcome, businessDispatchedCount: report.businessDispatchedCount, metrics: m, nativeEventKinds: (report.nativeGuardEvents || []).map(e => e.kind) }
  })

  await runScenario('S2-touch-between-steps', 'T1/T3 第1步完成后触碰 B：TS pre-execute 在原生前否决第2步', async () => {
    await probeReq('probe:configure', { touchAfterStep1Window: 202 })
    const report = await svcOn.runTwoStep(makeTask())
    const s = await snap()
    check(report.stopReason === 'user-takeover' && report.outcome === 'yielded', 'S2_NOT_TAKEOVER', { outcome: report.outcome, stop: report.stopReason, cat: report.stopCategory })
    check(s.businessArrivals.length === 1 && s.deliveries.length === 1, 'S2_STEP2_REACHED_NATIVE_OR_DELIVERED', { arrivals: s.businessArrivals, deliveries: s.deliveries.length })
    const m = receiptsOk(report, s, { expectTakeover: true })
    return { outcome: report.outcome, stopReason: report.stopReason, stopCategory: report.stopCategory, actorKind: report.actorKind, businessArrivals: s.businessArrivals.length, metrics: m }
  })

  await runScenario('S3-intent-touch-dispatch-B', 'intent < touch < dispatch：原生 Perform 紧前窗口拦截（触碰 B）', async () => {
    await probeReq('probe:configure', { touchBeforeCallNumber: 2, touchWindow: 202, touchDelayMs: 25 })
    const report = await svcOn.runTwoStep(makeTask())
    const s = await snap()
    const touch = s.interventions.find(iv => iv.delivered === true)
    const a2 = report.steps[1]?.attempts?.at(-1)
    check(touch && a2 && Number.isFinite(a2.intentAt), 'S3_MISSING_TOUCH_OR_ATTEMPT', { touch, a2 })
    check(a2.intentAt <= touch.eventAt, 'S3_INTENT_NOT_BEFORE_TOUCH', { intentAt: a2.intentAt, touchAt: touch.eventAt })
    const vetoAfterTouch = s.vetoes.filter(v => v.code === 'BATCH_GUARD_STOPPED' && Number(v.atMs) >= Number(touch.eventAt))
    check(vetoAfterTouch.length >= 1 || a2.replyAt >= touch.eventAt, 'S3_DISPATCH_GATE_NOT_AFTER_TOUCH', { replyAt: a2.replyAt, touchAt: touch.eventAt, vetoes: s.vetoes })
    check(report.stopReason === 'user-takeover' && report.outcome === 'yielded' && report.actorKind === 'external-input', 'S3_WRONG_STOP_OR_ACTOR', { stop: report.stopReason, cat: report.stopCategory, actor: report.actorKind })
    check(a2.dispatched === false && s.deliveries.length === 1, 'S3_STEP2_SIDE_EFFECT_HAPPENED', { d2: a2.dispatched, deliveries: s.deliveries })
    const m = receiptsOk(report, s, { expectTakeover: true })
    return { intentAt: a2.intentAt, touchEventAt: touch.eventAt, replyAt: a2.replyAt, nativeVetoAt: vetoAfterTouch[0]?.atMs ?? null, orderingProven: a2.intentAt <= touch.eventAt && (vetoAfterTouch.length >= 1 || a2.replyAt >= touch.eventAt), stopReason: report.stopReason, actorKind: report.actorKind, metrics: m }
  })

  await runScenario('S3b-intent-touch-dispatch-dialog', 'intent < touch < dispatch：触碰 B 的归属对话框 203 同样原生拦停', async () => {
    await probeReq('probe:configure', { touchBeforeCallNumber: 2, touchWindow: 203, touchDelayMs: 25 })
    const report = await svcOn.runTwoStep(makeTask())
    const s = await snap()
    const touch = s.interventions.find(iv => iv.delivered === true && Number(iv.windowHwnd) === 203)
    check(touch && report.stopReason === 'user-takeover' && report.outcome === 'yielded' && s.deliveries.length === 1, 'S3B_DIALOG_TAKEOVER_FAILED', { stop: report.stopReason, touch, deliveries: s.deliveries.length })
    const m = receiptsOk(report, s, { expectTakeover: true })
    return { stopReason: report.stopReason, touchWindowHwnd: touch.windowHwnd, touchAt: touch.eventAt, metrics: m }
  })

  await runScenario('S4-non-target-touch-no-takeover', 'T2/T6 同 PID 无关弹窗 301 与 A 窗口 101 触碰不误接管', async () => {
    const gate = afterStep1Then(async () => {
      await probeReq('probe:externalTouch', { window: 301 })
      await probeReq('probe:externalTouch', { window: 101 })
    }, 'GATE_DONE', 40)
    const report = await svcOn.runTwoStep(makeTask({ waitBeforeSecond: { containsText: 'GATE_DONE', timeoutMs: 2500, intervalMs: 30 } }))
    await gate.promise
    const s = await snap()
    check(report.outcome === 'verified-completed' && report.stopReason === null, 'NON_TARGET_MIS_TAKEOVER', { outcome: report.outcome, stop: report.stopReason })
    const m = receiptsOk(report, s, { touchOnlyNonTarget: true })
    check(m.independentTaskSideEffectCount === 2 && s.interventions.length >= 2, 'NON_TARGET_EVIDENCE_MISSING', { m, iv: s.interventions })
    return { outcome: report.outcome, touchedWindows: s.interventions.map(iv => iv.windowHwnd), metrics: m }
  })

  await runScenario('S4b-owned-dialog-touch-yields', '归属对话框 203 触碰属于保护范围并触发让权', async () => {
    const gate = afterStep1Then(() => probeReq('probe:externalTouch', { window: 203 }), 'GATE_DONE', 80)
    const report = await svcOn.runTwoStep(makeTask({ waitBeforeSecond: { containsText: 'GATE_DONE', timeoutMs: 2500, intervalMs: 30 } }))
    await gate.promise
    const s = await snap()
    check(report.stopReason === 'user-takeover' && report.outcome === 'yielded' && s.deliveries.length === 1, 'DIALOG_TOUCH_NOT_YIELDED', { stop: report.stopReason, d: s.deliveries.length })
    const m = receiptsOk(report, s, { expectTakeover: true })
    return { stopReason: report.stopReason, outcome: report.outcome, metrics: m }
  })

  await runScenario('S5-wait-touch-and-schedule-only', '条件等待期真实触碰让权；schedule-only 本身不构成介入', async () => {
    const gate = afterStep1Then(async () => {
      await probeReq('probe:externalTouch', { window: 202 })
      await probeReq('probe:scheduleOnly')
    }, 'COND_READY_05', 100)
    const report = await svcOn.runTwoStep(makeTask({ waitBeforeSecond: { containsText: 'COND_READY_05', timeoutMs: 2500, intervalMs: 30 } }))
    await gate.promise
    const s = await snap()
    check(report.stopReason === 'user-takeover' && report.outcome === 'yielded' && s.deliveries.length === 1 && s.schedules.length === 1, 'S5_TOUCH_DURING_WAIT_FAILED', { stop: report.stopReason, d: s.deliveries.length, sc: s.schedules.length })
    const m = receiptsOk(report, s, { expectTakeover: true })
    check(m.scheduleOnlyCount === 1 && m.postTouchTaskDeliveries === 0, 'S5_SCHEDULE_OR_POST_TOUCH_BAD', m)

    await clearLedger()
    const gate2 = afterStep1Then(() => probeReq('probe:scheduleOnly'), 'ONLY_SCHED_GATE', 50)
    const report2 = await svcOn.runTwoStep(makeTask({ waitBeforeSecond: { containsText: 'ONLY_SCHED_GATE', timeoutMs: 2500, intervalMs: 30 } }))
    await gate2.promise
    const s2 = await snap()
    check(report2.outcome === 'verified-completed' && report2.stopReason === null && s2.schedules.length === 1 && s2.interventions.length === 0, 'SCHEDULE_ONLY_TREATED_AS_TOUCH', { outcome: report2.outcome, stop: report2.stopReason })
    receiptsOk(report2, s2)
    return { withTouchStopReason: report.stopReason, withTouchOutcome: report.outcome, scheduleOnlyCount: m.scheduleOnlyCount, scheduleOnlyAloneOutcome: report2.outcome }
  })

  await runScenario('S5b-condition-timeout', '条件等待超时在第2步业务派发前停止且只完成第1步', async () => {
    const report = await svcOn.runTwoStep(makeTask({ waitBeforeSecond: { containsText: 'NEVER_SHOW_05', timeoutMs: 260, intervalMs: 40 } }))
    const s = await snap()
    check(report.stopReason === 'condition-timeout' && report.outcome === 'needs-confirmation', 'COND_TIMEOUT_STOP_MISMATCH', { stop: report.stopReason, outcome: report.outcome })
    check(report.steps[1]?.skippedBeforeDispatch === true && report.steps[1].attempts.length === 0, 'COND_TIMEOUT_STEP2_ATTEMPTED', report.steps[1])
    check(s.deliveries.length === 1 && report.businessDispatchedCount === 1, 'COND_TIMEOUT_SIDE_EFFECT_COUNT', s.deliveries.length)
    receiptsOk(report, s)
    return { stopReason: report.stopReason, outcome: report.outcome, step2Skipped: report.steps[1].skippedBeforeDispatch, businessDispatchedCount: report.businessDispatchedCount }
  })

  await runScenario('S6-peer-agent', '另一 Agent（peer）介入触发 other-agent 让权且不计入本任务副作用', async () => {
    const gate = afterStep1Then(() => probeReq('probe:peerDispatch', { window: 202 }), 'GATE_DONE', 90)
    const report = await svcOn.runTwoStep(makeTask({ waitBeforeSecond: { containsText: 'GATE_DONE', timeoutMs: 2500, intervalMs: 30 } }))
    await gate.promise
    const s = await snap()
    check(report.stopReason === 'peer-agent' && report.stopCategory === 'other-agent' && report.actorKind === 'agent' && report.outcome === 'yielded', 'PEER_STOP_MISMATCH', { stop: report.stopReason, cat: report.stopCategory, actor: report.actorKind, outcome: report.outcome })
    const m = receiptsOk(report, s)
    check(s.deliveries.filter(d => d.isPeer).length === 1 && m.independentTaskSideEffectCount === 1, 'PEER_COUNT_MIXED', m)
    return { stopReason: report.stopReason, stopCategory: report.stopCategory, actorKind: report.actorKind, outcome: report.outcome, metrics: m, peerDeliveries: s.deliveries.filter(d => d.isPeer).length }
  })

  await runScenario('S7-same-window-tab-refused', 'T7 同窗口不同标签拓扑拒绝启动且零业务到达', async () => {
    const r1 = await svcOn.runTwoStep(makeTask({ otherWindowId: '202' }))
    const r2 = await svcOn.runTwoStep(makeTask({ topologyKind: 'browser-two-tabs' }))
    const s = await snap()
    for (const r of [r1, r2]) check(r.outcome === 'not-executed' && r.stopReason === 'SAME_WINDOW_TAB_REFUSED' && r.businessDispatchedCount === 0, 'TAB_REFUSAL_FAILED', r)
    check(s.businessArrivals.length === 0 && s.deliveries.length === 0, 'TAB_REFUSAL_SENT_NATIVE_CALLS', s.businessArrivals)
    return { outcomes: [r1.stopReason, r2.stopReason], nativeBusinessArrivals: s.businessArrivals.length }
  })

  await runScenario('S7b-window-rebuild-and-lock', '窗口实例重建与锁屏/会话未知均安全停步、第2步零副作用', async () => {
    const gate = afterStep1Then(() => probeReq('probe:rebuildWindow'), 'GATE_DONE', 60)
    const r1 = await svcOn.runTwoStep(makeTask({ waitBeforeSecond: { containsText: 'GATE_DONE', timeoutMs: 2500, intervalMs: 30 } }))
    await gate.promise
    let s = await snap()
    check(r1.stopReason === 'window-changed' && r1.outcome === 'yielded' && s.deliveries.length === 1, 'WINDOW_REBUILD_NOT_STOPPED', { stop: r1.stopReason, d: s.deliveries.length, steps: r1.steps[1]?.attempts })
    receiptsOk(r1, s)
    const windowChangedEvidence = { stopReason: r1.stopReason, stopCategory: r1.stopCategory, outcome: r1.outcome, deliveries: s.deliveries.length }

    await clearLedger()
    const gate2 = afterStep1Then(() => probeReq('probe:setLocked', { value: true }), 'GATE_DONE', 60)
    const r2 = await svcOn.runTwoStep(makeTask({ waitBeforeSecond: { containsText: 'GATE_DONE', timeoutMs: 2500, intervalMs: 30 } }))
    await gate2.promise
    s = await snap()
    check(r2.outcome === 'yielded' && r2.stopReason !== 'user-takeover' && r2.businessDispatchedCount === 1 && s.deliveries.length === 1, 'SESSION_LOCKED_NOT_STOPPED', { stop: r2.stopReason, cat: r2.stopCategory, d: s.deliveries.length })
    receiptsOk(r2, s)
    return { windowChanged: windowChangedEvidence, locked: { stopReason: r2.stopReason, stopCategory: r2.stopCategory, outcome: r2.outcome, businessDispatchedCount: r2.businessDispatchedCount } }
  })

  await runScenario('S7c-access-revoked', '权限撤销（APP_ACCESS_REVOKED）不冒充人工接管：事前零派发、事中仅第1步', async () => {
    await probeReq('probe:revokeAccess')
    const rBefore = await svcOn.runTwoStep(makeTask())
    let s = await snap()
    check(rBefore.outcome === 'not-executed' && rBefore.stopReason === 'APP_ACCESS_REVOKED' && rBefore.businessDispatchedCount === 0 && s.deliveries.length === 0, 'REVOKE_BEFORE_NOT_ZERO', { outcome: rBefore.outcome, stop: rBefore.stopReason, d: s.deliveries.length })
    check(rBefore.stopCategory !== 'takeover' && rBefore.stopReason !== 'user-takeover', 'REVOKE_MISLABELED_TAKEOVER_BEFORE')

    await clearLedger()
    const gate = afterStep1Then(() => probeReq('probe:revokeAccess'), 'GATE_DONE', 80)
    const rDuring = await svcOn.runTwoStep(makeTask({ waitBeforeSecond: { containsText: 'GATE_DONE', timeoutMs: 2500, intervalMs: 30 } }))
    await gate.promise
    s = await snap()
    check(rDuring.outcome === 'yielded' && rDuring.stopReason === 'APP_ACCESS_REVOKED' && rDuring.stopCategory === 'revoked' && rDuring.businessDispatchedCount === 1 && s.deliveries.length === 1, 'REVOKE_DURING_MISMATCH', { outcome: rDuring.outcome, stop: rDuring.stopReason, cat: rDuring.stopCategory, d: s.deliveries.length, att: rDuring.steps[1]?.attempts })
    check(rDuring.stopReason !== 'user-takeover', 'REVOKE_MISLABELED_TAKEOVER_DURING')
    receiptsOk(rDuring, s)
    return { before: { outcome: rBefore.outcome, stopReason: rBefore.stopReason, deliveries: 0 }, during: { outcome: rDuring.outcome, stopReason: rDuring.stopReason, stopCategory: rDuring.stopCategory, businessDispatchedCount: rDuring.businessDispatchedCount }, mechanism: 'wire-probe native APP_ACCESS_REVOKED through real dsh-cua NativeClient/access pipeline' }
  })

  await runScenario('S7d-cancellation', '取消：等待期取消零第2步副作用；慢动作在途取消如实处理且不继续投递', async () => {
    const ac = new AbortController()
    const gate = afterStep1Then(async () => { ac.abort('caller-cancelled-wait') }, null)
    const r1 = await svcOn.runTwoStep(makeTask({ signal: ac.signal, waitBeforeSecond: { containsText: 'NEVER_GATE', timeoutMs: 3000, intervalMs: 40 } }))
    await gate.promise
    let s = await snap()
    check(r1.outcome === 'cancelled' && r1.businessDispatchedCount === 1 && s.deliveries.length === 1, 'CANCEL_DURING_WAIT_MISMATCH', { outcome: r1.outcome, stop: r1.stopReason, cat: r1.stopCategory, d: s.deliveries.length, reported: r1.businessDispatchedCount })
    receiptsOk(r1, s)

    await clearLedger()
    await probeReq('probe:configure', { actionDelayMs: 500 })
    const ac2 = new AbortController()
    const watcher = (async () => {
      for (let i = 0; i < 400; i++) {
        const p = await snap()
        if (p.businessArrivals.length >= 1) { ac2.abort('caller-cancel-slow-action'); return }
        await new Promise(r => setTimeout(r, 8))
      }
    })()
    const r2 = await svcOn.runTwoStep(makeTask({ signal: ac2.signal, actionDelayMs: undefined }))
    await watcher.catch(() => {})
    s = await snap()
    check(r2.outcome !== 'verified-completed' && r2.businessDispatchedCount === s.deliveries.filter(d => !d.isPeer).length, 'CANCEL_INFLIGHT_SIDE_EFFECT_MISMATCH', { outcome: r2.outcome, reported: r2.businessDispatchedCount, indep: s.deliveries.length })
    check(s.deliveries.length === 0, 'CANCELLED_SLOW_ACTION_DELIVERED_AFTER_ABORT', s.deliveries)
    return { duringWait: { outcome: r1.outcome, stopReason: r1.stopReason, stopCategory: r1.stopCategory, businessDispatchedCount: r1.businessDispatchedCount }, duringSlowAction: { outcome: r2.outcome, stopReason: r2.stopReason, stopCategory: r2.stopCategory, businessDispatchedCount: r2.businessDispatchedCount, independentDeliveries: s.deliveries.length, programSteps: r2.steps?.map(x => ({ step: x.step, attempts: x.attempts })) } }
  })

  await runScenario('S8-input-busy', '全局输入繁忙：超次数到限不派发不标接管；单次繁忙明确未发后重试成功', async () => {
    await probeReq('probe:configure', { busyCallsRemaining: 3 })
    const r1 = await svcOn.runTwoStep(makeTask({ busyRetry: { maxRetries: 1, delayMs: 30 } }))
    let s = await snap()
    check(r1.stopReason === 'input-busy' && r1.outcome === 'needs-confirmation' && r1.businessDispatchedCount === 0 && s.deliveries.length === 0, 'BUSY_LIMIT_MISMATCH', { stop: r1.stopReason, cat: r1.stopCategory, outcome: r1.outcome, d: s.deliveries.length, att: r1.steps[0]?.attempts })
    check(r1.steps[0].attempts.every(a => a.dispatched === false && a.busy === true), 'BUSY_ATTEMPT_MARKED_DISPATCHED')
    receiptsOk(r1, s)

    await clearLedger()
    await probeReq('probe:configure', { busyCallsRemaining: 1 })
    const r2 = await svcOn.runTwoStep(makeTask({ busyRetry: { maxRetries: 2, delayMs: 30 } }))
    s = await snap()
    const a0 = r2.steps[0].attempts[0], a1 = r2.steps[0].attempts[1]
    check(r2.outcome === 'verified-completed' && r2.steps[0].attempts.length === 2 && a0.dispatched === false && a0.errorCode === 'USER_ACTIVE' && a1.dispatched === true, 'BUSY_RETRY_ONCE_FAILED', r2.steps[0].attempts)
    check(r2.businessDispatchedCount === 2 && s.deliveries.length === 2, 'BUSY_RETRY_SIDE_EFFECT_COUNT', s.deliveries.length)
    receiptsOk(r2, s)
    return { exhausted: { stopReason: r1.stopReason, outcome: r1.outcome, busyRefused: r1.busyRefused, attempts: r1.steps[0].attempts.map(a => ({ dispatched: a.dispatched, errorCode: a.errorCode, busy: a.busy })) }, retrySucceeded: { outcome: r2.outcome, attempts: r2.steps[0].attempts.map(a => ({ dispatched: a.dispatched, errorCode: a.errorCode })), businessDispatchedCount: r2.businessDispatchedCount } }
  })

  await runScenario('S9-stale-observation', '过期 snapshotId 剥离重读；控件树重建后旧 elementId 零派发拒绝', async () => {
    const base = makeTask()
    base.steps[0] = { ...base.steps[0], params: { ...base.steps[0].params, snapshotId: 'snap-0-FORGED-OLD' } }
    const r1 = await svcOn.runTwoStep(base)
    let s = await snap()
    check(r1.outcome === 'verified-completed' && r1.steps[0].attempts[0].snapshotId !== 'snap-0-FORGED-OLD', 'STALE_SNAPSHOT_NOT_REPLACED', r1.steps[0].attempts[0])

    await clearLedger()
    await probeReq('probe:rebuildControls')
    const r2 = await svcOn.runTwoStep(makeTask())
    s = await snap()
    check(r2.businessDispatchedCount === 0 && s.deliveries.length === 0 && r2.outcome !== 'verified-completed', 'STALE_ELEMENT_DISPATCHED', { outcome: r2.outcome, d: s.deliveries.length, att: r2.steps[0]?.attempts })
    check(r2.steps[0].attempts[0].errorCode === 'ELEMENT_NOT_IN_FRESH_OBSERVATION' && r2.steps[0].attempts[0].dispatched === false, 'STALE_ELEMENT_WRONG_ERROR', r2.steps[0].attempts[0])
    return { forgedSnapshotIgnored: r1.outcome === 'verified-completed', actualSnapshotId: r1.steps[0].attempts[0].snapshotId, staleElement: { stopReason: r2.stopReason, stopCategory: r2.stopCategory, outcome: r2.outcome, errorCode: r2.steps[0].attempts[0].errorCode, deliveries: s.deliveries.length } }
  })

  await runScenario('S10-activity-notice-and-narrow-scope', '不吞宿主原活动提醒；守卫窄作用域不误伤非本任务调用', async () => {
    // 直接对守卫桥做多次 arm/status/disarm 只读查询，不得增加模型 takeWindowActivity 次数。
    const beforeBridge = (await snap()).takeCalls
    const armed = await bridge.arm({ appHandle: 'appB', windowId: '202', durationMs: 15000 })
    await bridge.status({ guardId: armed.guardId })
    await bridge.status({ guardId: armed.guardId })
    await bridge.disarm({ guardId: armed.guardId })
    const afterBridge = (await snap()).takeCalls
    check(afterBridge === beforeBridge, 'GUARD_BRIDGE_DRAINED_MODEL_ACTIVITY', { beforeBridge, afterBridge })

    // 外部触碰 B（无租约时不锁存接管，但原生活动监控队列应留下真实来源记录）。
    await probeReq('probe:externalTouch', { window: 202 })
    const beforePreStep = (await snap()).takeCalls
    const decision = await root.waterfall('agent/pre-step', { agent, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages: [] }))
    const afterPreStep = (await snap()).takeCalls
    const msgText = JSON.stringify(decision?.messages ?? [])
    check(afterPreStep > beforePreStep && Array.isArray(decision?.messages) && decision.messages.length > 0, 'PRE_STEP_ACTIVITY_REMINDER_LOST', { beforePreStep, afterPreStep, messages: msgText.slice(0, 400) })

    // 本任务守卫激活期间，另一个并行根调用/另一个 Agent 的非白名单 paste 不被本任务守卫拒绝（窄作用域）。
    await clearLedger()
    const gate = afterStep1Then(async () => {
      const other = await root.tools.execute({
        calls: [{ id: 'parallel-unrelated-root-' + Date.now(), name: 'run_code', arguments: JSON.stringify({ code: "try { const r = await tools.cua({ method: 'paste', params: { appHandle: 'appB', windowId: '202', text: 'parallel' } }); inspect('PASTE_RES=' + JSON.stringify(r)); } catch (e) { inspect('PASTE_ERR=' + String(e && e.message || e)); }" }) }],
        agent: agent2, signal: AbortSignal.timeout(15000),
      })
      const txt = JSON.stringify(other.results[0].result)
      globalThis.__t05ParallelOther = txt
    }, 'GATE_DONE', 40)
    const report = await svcOn.runTwoStep(makeTask({ waitBeforeSecond: { containsText: 'GATE_DONE', timeoutMs: 4000, intervalMs: 30 } }))
    await gate.promise
    const otherTxt = globalThis.__t05ParallelOther || ''
    check(!otherTxt.includes('BATCH_GUARD_STOPPED'), 'NARROW_SCOPE_LEAKED_TO_OTHER_ROOT_CALL', otherTxt.slice(0, 300))
    return { takeCallsUnchangedByGuardStatus: afterBridge === beforeBridge, preStepTakeCallsDelta: afterPreStep - beforePreStep, preStepMessagePreview: msgText.slice(0, 220), taskOutcomeAfterParallelOther: report.outcome, otherCallBlockedByGuard: otherTxt.includes('BATCH_GUARD_STOPPED') }
  })

  await agent._disposeScope().catch(() => {})
  await agent2._disposeScope().catch(() => {})
  await probeControl.dispose().catch(() => {})
  await root.fiber.dispose().catch(() => {})
  await router.dispose()
  fs.rmSync(bundleDir, { recursive: true, force: true })
  bundleDir = undefined
  const passCount = results.filter(r => r.pass).length
  finish({ ok: passCount === results.length, passCount, totalCount: results.length, provenance: { kind: 'offline-real-component', realDesktopTested: false, realModelTested: false, realHumanInterventionTested: false }, results }, passCount === results.length ? 0 : 1)
} catch (err) {
  try { if (router) await router.dispose() } catch {}
  try { if (bundleDir) fs.rmSync(bundleDir, { recursive: true, force: true }) } catch {}
  finish({ ok: false, fatal: String(err && err.stack || err) }, 1)
}