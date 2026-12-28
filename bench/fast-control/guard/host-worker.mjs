// 05 批内接管保护：在真实 DSH 宿主（Cordis + ToolsService + NodePtcRuntime + PtcToolRegistry + installCua）下，
// 由隔离 Agent 经公开 ctx.tools.execute 驱动 run_code 或专用 cua_run_code；两者都使用 C# 线探针。
// 本进程须以 ELECTRON_RUN_AS_NODE=1 启动；不使用真实桌面/真实模型/真实人类介入，证据如实标 offline-real-component。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'
import { offlineProgram, offlineVersion } from '../forms-host/offline-version.mjs'
import { createProbeRouter } from './probe-router.mjs'

const outFile = process.env.T05_OUT_FILE
const dedicated = process.argv[2] === '--cua-program'
const lostReceipt = dedicated && process.argv[3] === '--missing-receipt'
const programTool = dedicated ? 'cua_run_code' : 'run_code'
const worktree = process.env.T05_WORKTREE || process.cwd()
const finish = (obj, code) => { fs.writeFileSync(outFile, JSON.stringify(obj), 'utf8'); process.exit(code) }

let router, bundleDir
try {
  if (process.type !== undefined) throw new Error('host-worker 必须在 ELECTRON_RUN_AS_NODE 纯 Node 模式运行')
  const dshInstall = process.env.DSH_INSTALL_DIR
  if (!dshInstall) throw new Error('缺少 DSH_INSTALL_DIR 环境锚点，拒绝猜测本地安装路径')
  const requireFromDsh = createRequire(path.join(dshInstall, 'package.json'))
  const version = offlineVersion(requireFromDsh)
  const importDsh = async spec => import(pathToFileURL(requireFromDsh.resolve(spec)).href)
  const dotnetRoot = process.env.DOTNET_ROOT || path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'dotnet')
  const dotnetLocal = path.join(dotnetRoot, 'dotnet.exe')
  const dotnet = fs.existsSync(dotnetLocal) ? dotnetLocal : 'dotnet'
  const dll = path.join(worktree, 'upstream/computer-use/cua-windows/native/.build/Protocol.Tests/bin/Guard05/net10.0-windows10.0.19041/Protocol.Tests.dll')
  if (!fs.existsSync(dll)) throw new Error('缺少已编译 Protocol.Tests.dll: ' + dll)

  let esbuild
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
        'export { installGuard05Request } from "./bench/fast-control/lab/guard05-host.mjs";',
        'export { guard05Command } from "./bench/fast-control/lab/guard05-contract.mjs";',
        'export { Config, name, inject, apply } from "./upstream/computer-use/cua-windows/src/index.ts";',
      ].join('\n'),
      resolveDir: worktree, loader: 'ts',
    },
    outfile: bundlePath, bundle: true, platform: 'node', format: 'esm', target: 'node22',
    plugins: [{
      name: 'host-file-urls',
      setup(b) {
        // These probes always supply helperPath. 0.4 removed the rc.4 build export;
        // reject accidental compilation rather than installing another host or starting a helper.
        if (version === '0.4.0-rc.1') {
          b.onResolve({ filter: /^@deepseek-ai\/dsh-cua\/native-build$/ }, args => ({ path: args.path, namespace: 'probe-only' }))
          b.onLoad({ filter: /.*/, namespace: 'probe-only' }, () => ({
            contents: 'export function buildNativeExecutable() { throw new Error("Unexpected native build in Guard05 probe") }' +
              'export function sourceNativePackage() { throw new Error("Unexpected helper lookup in Guard05 probe") }',
          }))
        }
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
  await root.plugin(ComputerUseRegistry)

  if (dedicated) {
    await root.plugin(await importDsh('@deepseek-ai/dsh-tool-registry-native'))
  } else {
    await root.plugin(NodePtcRuntime, { ...(version === '0.3.0-rc.4' && { executionMode: 'per-call' }), timeoutMs: 25000, maxTimeoutMs: 60000 })
    const ptcRegistry = new PtcToolRegistry(root, { name: 'run_code', runtime: offlineProgram(root.ptcRuntime, version, true), config: { maxParallelSubCalls: 2, maxSubCalls: 128 } })
    root.tools.setRoot(ptcRegistry)
  }

  let taskContext = root
  if (dedicated) await root.inject(['tools', 'systemPrompt'], ctx => { taskContext = ctx })
  const sessionLog = []
  const makeAgent = id => {
    const a = { id, session: { id: 'sess-' + id, append: (...x) => sessionLog.push(x), firstLiveSeq: 0, header: { isSeeded: false } } }
    const sc = createScope(taskContext, a)
    a.ctx = sc.ctx
    a._disposeScope = () => sc.dispose()
    agentMap.set(a.id, a)
    return a
  }
  const agent = makeAgent('agent-t05-main')
  const agent2 = makeAgent('agent-t05-peer-agent')

  // Cold-start the real entry before the probe provider. There is no executable at this path.
  if (process.platform === 'win32') {
    const windows = root.plugin(plusBundle, {
      helperPath: path.join(bundleDir, 'no-native-helper.exe'), agentPreset: false, offerSkill: false, blockSystemInput: true,
    })
    await windows
    if (root.get('fastModelRoute')) throw new Error('没有宿主模型服务时不应挂载判断入口')
    const services = root.plugin(c => {
      c.provide('llm', { prepareCall() { throw new Error('启动不得请求模型') } })
      c.provide('subagentModelSelection', { allowedRoutes: () => undefined })
    })
    await services
    if (typeof root.get('fastModelRoute')?.startTask !== 'function') throw new Error('打包后的 Windows 插件没有挂载判断入口')
    await services.dispose()
    if (root.get('fastModelRoute')) throw new Error('策略卸载后仍有判断入口')
    await windows.dispose()
  }

  const AppIdHex = 'b'.repeat(64)
  const cuaConfig = CuaConfig({
    helperPath: 'Z:/offline-unused-helper.exe', agentPreset: dedicated ? 'ptc' : false, offerSkill: false, blockSystemInput: true,
    allowedApps: [
      { id: AppIdHex, name: 'FixtureB', executablePath: 'C:/fixture/FixtureB.exe' },
      { id: 'a'.repeat(64), name: 'FixtureA', executablePath: 'C:/fixture/FixtureA.exe' },
    ],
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
  const svcOff = installFastControlGuard(root, { enabled: false, nativeBridge: bridge })
  const svcOn = installFastControlGuard(root, { enabled: true, dedicatedCua: dedicated, nativeBridge: bridge, provenanceKind: 'offline-real-component', transportLabel: 'real-dsh-host-ptc-cua+nativeclient+csharp-batchguard' })

  const probeControl = new NativeClient(root, nativeConfig, () => winRuntime.connect())
  const probeReq = (method, params = {}) => probeControl.request(method, params, AbortSignal.timeout(8000))
  const snap = () => probeReq('probe:snapshot')
  const clearLedger = () => probeReq('probe:clearLedger')

  // 线探针原始请求小客户端：绕过 TS 端参数预检，直接验证原生/线端目标解析与租约拒绝。
  const rawClient = entry => {
    let seq = 0, buf = ''
    const pending = new Map()
    entry.stdout.on('data', chunk => {
      buf += chunk.toString('utf8')
      let i
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1)
        if (!line) continue
        let msg; try { msg = JSON.parse(line) } catch { continue }
        const fn = pending.get(msg.id)
        if (fn) { pending.delete(msg.id); fn(msg) }
      }
    })
    return {
      entry,
      send(method, params = {}) {
        if (entry.closed) return Promise.reject(new Error('RAW_CHANNEL_CLOSED'))
        const id = 'raw-' + (++seq) + '-' + Math.random().toString(36).slice(2, 7)
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => { if (pending.delete(id)) reject(new Error('raw request timeout: ' + method)) }, 8000)
          pending.set(id, m => { clearTimeout(timer); resolve(m) })
          entry.stdin.write(JSON.stringify({ id, method, params }) + '\n')
        })
      },
    }
  }

  if (dedicated) {
    // installCua publishes its private registry asynchronously when the program runtime is ready.
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { off(); reject(new Error('CUA program registration timed out: ' + root.tools.getAll(agent).map(t => t.name))) }, 5000)
      const ready = () => {
        if (!root.tools.get('cua_run_code', agent)) return
        clearTimeout(timer); off(); resolve()
      }
      const off = root.on('tools/change', ready)
      ready()
    })
    if (!root.tools.get('cua_run_code', agent) || root.tools.get('run_code', agent)) throw new Error('Expected only the dedicated CUA program tool')
  }
  const callProgram = async (code, tag) => {
    const res = await root.tools.execute({
      calls: [{ id: 'main-cua-' + tag + '-' + Math.random().toString(36).slice(2, 7), name: programTool, arguments: JSON.stringify({ code, description: '测试主连接选择/观察窗口' }) }],
      agent, signal: AbortSignal.timeout(20000),
    })
    return res.results[0].result
  }
  const callMainCua = (method, params, tag) => {
    const code = "const r = await tools.cua({ method: " + JSON.stringify(method) + ", params: " + JSON.stringify(params) + " }); inspect('CUA_OK=' + JSON.stringify(r));"
    return callProgram(code, tag)
  }

  if (dedicated) {
    for (const [role, windowId] of [['A', '101'], ['B', '202']]) {
      const app = await callMainCua('getApp', { selector: 'probeApp' + role }, 'bind-' + role)
      if (app.isError) throw new Error('Could not bind fixture ' + role)
      const read = await callMainCua('getState', { appHandle: 'app' + role, windowId, showDiff: false }, 'observe-' + role)
      if (read.isError) throw new Error('Could not observe fixture ' + role)
    }
    const setup = await snap()
    if (setup.treeReads.map(r => r.windowId).join(',') !== '101,202' || setup.businessArrivals.length || setup.deliveries.length) {
      throw new Error('Expected read-only A and B observations before the guarded batch')
    }
  } else {
    const setupRes = await callMainCua('getApp', { selector: 'probeAppB' }, 'setup-b')
    if (setupRes.isError) throw new Error('公开 getApp 设置失败: ' + JSON.stringify(setupRes.error))
  }

  async function armObservedB(durationMs) {
    const target = { appHandle: 'appB', windowId: '202' }
    const state = await callMainCua('getState', target, 'observe-b')
    const log = state.value?.logs?.find(x => x.startsWith('CUA_OK='))
    check(log, 'MISSING_B_OBSERVATION')
    return bridge.arm({ ...target, snapshotId: JSON.parse(log.slice(7)).snapshotId, durationMs })
  }

  const makeTask = extra => ({
    taskId: 'task-' + Math.random().toString(36).slice(2, 8),
    optIn: { enabled: true, source: 'explicit-task-optin' },
    appHandle: 'appB', windowId: '202', agent,
    steps: [
      { method: 'setValue', params: { elementId: '1/2/101', value: 'VAL_ONE_05' } },
      { method: 'setValue', params: { elementId: dedicated ? '1/2/101' : '1/2/102', value: 'VAL_TWO_05' } },
    ],
    busyRetry: { maxRetries: 1, delayMs: 40 },
    ...extra,
  })
  const waitGate = (text = 'GATE_DONE', timeoutMs = 2500, intervalMs = 30) => ({ elementId: '1/2/103', containsValue: text, timeoutMs, intervalMs })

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
    if (lostReceipt && !id.startsWith('S15-')) return
    if (dedicated ? !/^S(1|2|3|15)-/.test(id) : id.startsWith('S15-')) return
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
  const check = (cond, code, info) => { if (!cond) { throw new Error(code + (info !== undefined ? ': ' + JSON.stringify(info).slice(0, 900) : '')) } }
  const receiptsOk = (report, probe, extra = {}) => {
    const r = checkIndependentReceipts({ report, probe, protectedWindowIds: [202, 203], ...extra })
    check(r.ok, 'INDEPENDENT_RECEIPTS_CHECK_FAILED', r.failures)
    return r.metrics
  }
  const checkWritePath = (report, expected) => {
    const stages = report.nativeGuardEvents.filter(e => ['request-bound', 'write-check', 'self-dispatch', 'stop'].includes(e.kind))
    check(stages.map(e => e.kind).join(',') === expected && stages.every((e, i) => e.windowId === '202' &&
      Number.isFinite(e.atMs) && (!i || e.seq > stages[i - 1].seq)), 'GUARDED_WRITE_STAGES_MISMATCH', stages)
  }

  await runScenario('S0-default-off', '默认关闭：生产 Config 无 fastGuardEnabled、无 cuaFastGuard 服务、显式 disabled 零副作用拒绝', async () => {
    const cfgDefault = plusBundle.Config({})
    check(cfgDefault.fastGuardEnabled === undefined, 'PLUS_DEFAULT_FAST_GUARD_FIELD_PRESENT', cfgDefault.fastGuardEnabled)
    check(root.cuaFastGuard === undefined, 'ROOT_SERVICE_ALREADY_PROVIDED_BEFORE_CHECK', root.cuaFastGuard)
    check(root.cuaFastGuard === undefined, 'SVC_PROVIDED_CUA_FAST_GUARD_SERVICE', typeof root.cuaFastGuard)
    const prodRefusal = await svcOff.runTwoStep(makeTask())
    const off = prodRefusal
    const s = await snap()
    check(off.outcome === 'not-executed' && off.stopReason === 'FAST_GUARD_DISABLED' && off.businessDispatchedCount === 0, 'DEFAULT_OFF_NOT_REFUSED', { outcome: off.outcome, stop: off.stopReason })
    check(s.deliveries.length === 0 && s.businessArrivals.length === 0 && s.takeCalls === 0, 'DEFAULT_OFF_SIDE_EFFECT', { d: s.deliveries.length, a: s.businessArrivals.length, take: s.takeCalls })
    check(root.cuaFastGuard === undefined, 'SVC_STILL_PROVIDED_SERVICE_AFTER_RUN')
    return { fastGuardEnabledDefault: cfgDefault.fastGuardEnabled, cuaFastGuardProvided: root.cuaFastGuard !== undefined, svcOnProvidesService: svcOn !== null && root.cuaFastGuard !== undefined, offOutcome: off.outcome, offStopReason: off.stopReason, deliveries: s.deliveries.length, arrivals: s.businessArrivals.length }
  })

  await runScenario('S1-normal-two-step', 'T1 正常批内两步 setValue+setValue 全部单节点核验完成且证据一致', async () => {
    if (dedicated) await callProgram("const SPEC = 'existing-owner';", 'seed-local')
    const report = await svcOn.runTwoStep(makeTask())
    const s = await snap()
    check(report.outcome === 'verified-completed' && report.lastVerifiedStep === 2, 'NORMAL_NOT_COMPLETED', { outcome: report.outcome, stop: report.stopReason, steps: report.steps.map(x => ({ step: x.step, att: x.attempts })) })
    if (dedicated) {
      const scope = await callProgram("inspect(SPEC === 'existing-owner' && typeof summary === 'undefined' && typeof obsLog === 'undefined' ? 'isolated' : 'leaked')", 'check-local')
      check(scope.value?.logs?.some(line => line.trim() === 'isolated'), 'GUARD_STATE_RETAINED_IN_PROGRAM')
      check(s.deliveries.length === 2 && s.deliveries.every(d => d.windowId === 202 && d.elementId === '1/2/101') &&
        s.deliveries[0].text === 'VAL_ONE_05' && s.deliveries[1].text === 'VAL_TWO_05', 'DEDICATED_SAME_FIELD_RECEIPTS')
    }
    check(report.businessDispatchedCount === 2 && report.programDispatchedCount === 2 && report.guardHookCoverageOk === true, 'NORMAL_COUNT_OR_HOOK_COVERAGE', { b: report.businessDispatchedCount, p: report.programDispatchedCount, h: report.guardHookCoverageOk })
    check(report.guardDisarmed === true && s.guardHasActiveLeases === false && report.nativeGuardEvents.length >= 2, 'NORMAL_GUARD_NOT_DISARMED')
    check(s.treeReads.length === 4 && report.treeReads.length === 3, 'NORMAL_REDUNDANT_TREE_READS', { native: s.treeReads.length, batch: report.treeReads.length })
    const m = receiptsOk(report, s)
    checkWritePath(report, 'request-bound,write-check,self-dispatch,request-bound,write-check,self-dispatch')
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
    checkWritePath(report, 'request-bound,write-check,self-dispatch,stop')
    const m = receiptsOk(report, s, { expectTakeover: true })
    return { outcome: report.outcome, stopReason: report.stopReason, stopCategory: report.stopCategory, actorKind: report.actorKind, businessArrivals: s.businessArrivals.length, metrics: m }
  })

  await runScenario('S3-intent-touch-dispatch-B', 'arrival < touch < native veto/阻止：原生 Perform 紧前窗口拦截（同单调钟域序号与时间证序）', async () => {
    await probeReq('probe:configure', { touchBeforeCallNumber: 2, touchWindow: 202, touchDelayMs: 25 })
    const report = await svcOn.runTwoStep(makeTask())
    const s = await snap()
    const touch = s.interventions.find(iv => iv.delivered === true)
    const arrivalsB = s.businessArrivals.filter(a => Number(a.windowId) === 202)
    const a2 = report.steps[1]?.attempts?.at(-1)
    check(touch && arrivalsB.length === 2 && a2, 'S3_MISSING_TOUCH_OR_ARRIVALS', { touch, arrivals: arrivalsB.length })
    const dispatchAt2 = Number(arrivalsB[1].dispatchAt)
    const touchAt = Number(touch.eventAt)
    const vetoAfterTouch = s.vetoes.filter(v => Number(v.atMs) >= touchAt && String(v.reason).startsWith('BATCH_GUARD_STOPPED'))
    check(dispatchAt2 < touchAt, 'S3_ARRIVAL_NOT_BEFORE_TOUCH', { dispatchAt2, touchAt, clock: s.clock })
    check(vetoAfterTouch.length >= 1 && Number(vetoAfterTouch[0].atMs) >= touchAt, 'S3_NATIVE_VETO_NOT_AFTER_TOUCH', { vetoes: s.vetoes, touchAt })
    check(report.stopReason === 'user-takeover' && report.outcome === 'yielded' && report.actorKind === 'external-input', 'S3_WRONG_STOP_OR_ACTOR', { stop: report.stopReason, cat: report.stopCategory, actor: report.actorKind })
    check(a2.dispatched === false && s.deliveries.filter(d => !d.isPeer).length === 1, 'S3_STEP2_SIDE_EFFECT_HAPPENED', { d2: a2.dispatched, deliveries: s.deliveries.length })
    checkWritePath(report, 'request-bound,write-check,self-dispatch,request-bound,stop')
    const m = receiptsOk(report, s, { expectTakeover: true })
    return { clockDomain: s.clock.domain, arrivalDispatchAt2: dispatchAt2, touchEventAt: touchAt, nativeVetoAt: Number(vetoAfterTouch[0].atMs), orderingProven: dispatchAt2 < touchAt && Number(vetoAfterTouch[0].atMs) >= touchAt, stopReason: report.stopReason, actorKind: report.actorKind, metrics: m }
  })

  await runScenario('S3b-intent-touch-dispatch-dialog', 'arrival < touch < veto：触碰 B 的归属对话框 203 同样原生拦停', async () => {
    await probeReq('probe:configure', { touchBeforeCallNumber: 2, touchWindow: 203, touchDelayMs: 25 })
    const report = await svcOn.runTwoStep(makeTask())
    const s = await snap()
    const touch = s.interventions.find(iv => iv.delivered === true && Number(iv.windowHwnd) === 203)
    check(touch && report.stopReason === 'user-takeover' && report.outcome === 'yielded' && s.deliveries.filter(d => !d.isPeer).length === 1, 'S3B_DIALOG_TAKEOVER_FAILED', { stop: report.stopReason, touch, deliveries: s.deliveries.length })
    const arrivalsB = s.businessArrivals.filter(a => Number(a.windowId) === 202)
    const vetoAfterTouch = s.vetoes.filter(v => Number(v.atMs) >= Number(touch.eventAt) && String(v.reason).startsWith('BATCH_GUARD_STOPPED'))
    check(arrivalsB.length === 2 && Number(arrivalsB[1].dispatchAt) < Number(touch.eventAt) && vetoAfterTouch.length >= 1, 'S3B_CLOCK_ORDERING_FAILED', { arrivalsB: arrivalsB.map(a => a.dispatchAt), touchAt: touch.eventAt })
    const m = receiptsOk(report, s, { expectTakeover: true })
    return { stopReason: report.stopReason, touchWindowHwnd: touch.windowHwnd, touchAt: touch.eventAt, metrics: m }
  })

  await runScenario('S4-non-target-touch-no-takeover', 'T2/T6 同 PID 无关弹窗 301 与 A 窗口 101 触碰不误接管', async () => {
    const gate = afterStep1Then(async () => {
      await probeReq('probe:externalTouch', { window: 301 })
      await probeReq('probe:externalTouch', { window: 101 })
    }, 'GATE_DONE', 40)
    const report = await svcOn.runTwoStep(makeTask({ waitBeforeSecond: waitGate('GATE_DONE') }))
    await gate.promise
    const s = await snap()
    check(report.outcome === 'verified-completed' && report.stopReason === null, 'NON_TARGET_MIS_TAKEOVER', { outcome: report.outcome, stop: report.stopReason })
    const m = receiptsOk(report, s, { touchOnlyNonTarget: true })
    check(m.independentTaskSideEffectCount === 2 && s.interventions.length >= 2, 'NON_TARGET_EVIDENCE_MISSING', { m, iv: s.interventions })
    return { outcome: report.outcome, touchedWindows: s.interventions.map(iv => iv.windowHwnd), metrics: m }
  })

  await runScenario('S4b-owned-dialog-touch-yields', '归属对话框 203 触碰属于保护范围并触发让权', async () => {
    const gate = afterStep1Then(() => probeReq('probe:externalTouch', { window: 203 }), 'GATE_DONE', 80)
    const report = await svcOn.runTwoStep(makeTask({ waitBeforeSecond: waitGate('GATE_DONE') }))
    await gate.promise
    const s = await snap()
    check(report.stopReason === 'user-takeover' && report.outcome === 'yielded' && s.deliveries.filter(d => !d.isPeer).length === 1, 'DIALOG_TOUCH_NOT_YIELDED', { stop: report.stopReason, d: s.deliveries.length })
    const m = receiptsOk(report, s, { expectTakeover: true })
    return { stopReason: report.stopReason, outcome: report.outcome, metrics: m }
  })

  await runScenario('S5-wait-touch-and-schedule-only', '条件等待期真实触碰让权；schedule-only 本身不构成介入', async () => {
    const gate = afterStep1Then(async () => {
      await probeReq('probe:externalTouch', { window: 202 })
      await probeReq('probe:scheduleOnly')
    }, 'COND_READY_05', 100)
    const report = await svcOn.runTwoStep(makeTask({ waitBeforeSecond: waitGate('COND_READY_05') }))
    await gate.promise
    const s = await snap()
    check(report.stopReason === 'user-takeover' && report.outcome === 'yielded' && s.deliveries.filter(d => !d.isPeer).length === 1 && s.schedules.length === 1, 'S5_TOUCH_DURING_WAIT_FAILED', { stop: report.stopReason, d: s.deliveries.length, sc: s.schedules.length })
    const m = receiptsOk(report, s, { expectTakeover: true })
    check(m.scheduleOnlyCount === 1 && m.postTouchTaskDeliveries === 0, 'S5_SCHEDULE_OR_POST_TOUCH_BAD', m)

    await clearLedger()
    const gate2 = afterStep1Then(() => probeReq('probe:scheduleOnly'), 'ONLY_SCHED_GATE', 50)
    const report2 = await svcOn.runTwoStep(makeTask({ waitBeforeSecond: waitGate('ONLY_SCHED_GATE') }))
    await gate2.promise
    const s2 = await snap()
    check(report2.outcome === 'verified-completed' && report2.stopReason === null && s2.schedules.length === 1 && s2.interventions.length === 0, 'SCHEDULE_ONLY_TREATED_AS_TOUCH', { outcome: report2.outcome, stop: report2.stopReason })
    receiptsOk(report2, s2)
    return { withTouchStopReason: report.stopReason, withTouchOutcome: report.outcome, scheduleOnlyCount: m.scheduleOnlyCount, scheduleOnlyAloneOutcome: report2.outcome }
  })

  await runScenario('S5b-condition-timeout', '条件等待超时在第2步业务派发前停止且只完成第1步', async () => {
    const report = await svcOn.runTwoStep(makeTask({ waitBeforeSecond: waitGate('NEVER_SHOW_05', 260, 40) }))
    const s = await snap()
    check(report.stopReason === 'condition-timeout' && report.outcome === 'needs-confirmation', 'COND_TIMEOUT_STOP_MISMATCH', { stop: report.stopReason, outcome: report.outcome })
    check(report.steps[1]?.skippedBeforeDispatch === true && report.steps[1].attempts.length === 0, 'COND_TIMEOUT_STEP2_ATTEMPTED', report.steps[1])
    check(s.deliveries.filter(d => !d.isPeer).length === 1 && report.businessDispatchedCount === 1, 'COND_TIMEOUT_SIDE_EFFECT_COUNT', s.deliveries.length)
    receiptsOk(report, s)
    return { stopReason: report.stopReason, outcome: report.outcome, step2Skipped: report.steps[1].skippedBeforeDispatch, businessDispatchedCount: report.businessDispatchedCount }
  })

  await runScenario('S6-peer-agent', '另一 Agent（peer）介入触发 other-agent 让权且不计入本任务副作用', async () => {
    const gate = afterStep1Then(() => probeReq('probe:peerDispatch', { window: 202 }), 'GATE_DONE', 90)
    const report = await svcOn.runTwoStep(makeTask({ waitBeforeSecond: waitGate('GATE_DONE') }))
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
    const r1 = await svcOn.runTwoStep(makeTask({ waitBeforeSecond: waitGate('GATE_DONE') }))
    await gate.promise
    let s = await snap()
    check(r1.stopReason === 'window-changed' && r1.outcome === 'yielded' && s.deliveries.filter(d => !d.isPeer).length === 1, 'WINDOW_REBUILD_NOT_STOPPED', { stop: r1.stopReason, d: s.deliveries.length, steps: r1.steps[1]?.attempts })
    receiptsOk(r1, s)
    const windowChangedEvidence = { stopReason: r1.stopReason, stopCategory: r1.stopCategory, outcome: r1.outcome, deliveries: s.deliveries.length }

    await clearLedger()
    const gate2 = afterStep1Then(() => probeReq('probe:setLocked', { value: true }), 'GATE_DONE', 60)
    const r2 = await svcOn.runTwoStep(makeTask({ waitBeforeSecond: waitGate('GATE_DONE') }))
    await gate2.promise
    s = await snap()
    check(r2.outcome === 'yielded' && r2.stopReason !== 'user-takeover' && r2.businessDispatchedCount === 1 && s.deliveries.filter(d => !d.isPeer).length === 1, 'SESSION_LOCKED_NOT_STOPPED', { stop: r2.stopReason, cat: r2.stopCategory, d: s.deliveries.length })
    receiptsOk(r2, s)
    return { windowChanged: windowChangedEvidence, locked: { stopReason: r2.stopReason, stopCategory: r2.stopCategory, outcome: r2.outcome, businessDispatchedCount: r2.businessDispatchedCount } }
  })

  await runScenario('S7c-access-revoked', '权限撤销（APP_ACCESS_REVOKED）不冒充人工接管：事前零派发、事中仅第1步', async () => {
    await probeReq('probe:revokeAccess')
    const rBefore = await svcOn.runTwoStep(makeTask())
    let s = await snap()
    check(rBefore.outcome === 'not-executed' && rBefore.stopReason === 'APP_ACCESS_REVOKED' && rBefore.businessDispatchedCount === 0 && s.deliveries.length === 0, 'REVOKE_BEFORE_NOT_ZERO', { outcome: rBefore.outcome, stop: rBefore.stopReason, d: s.deliveries.length })
    check(rBefore.stopCategory !== 'takeover' && rBefore.stopReason !== 'user-takeover', 'REVOKE_MISLABELED_TAKEOVER_BEFORE')
    receiptsOk(rBefore, s)

    await clearLedger()
    const gate = afterStep1Then(() => probeReq('probe:revokeAccess'), 'GATE_DONE', 80)
    const rDuring = await svcOn.runTwoStep(makeTask({ waitBeforeSecond: waitGate('GATE_DONE') }))
    await gate.promise
    s = await snap()
    check(rDuring.outcome === 'yielded' && rDuring.stopReason === 'APP_ACCESS_REVOKED' && rDuring.stopCategory === 'revoked' && rDuring.businessDispatchedCount === 1 && s.deliveries.filter(d => !d.isPeer).length === 1, 'REVOKE_DURING_MISMATCH', { outcome: rDuring.outcome, stop: rDuring.stopReason, cat: rDuring.stopCategory, d: s.deliveries.length })
    check(rDuring.stopReason !== 'user-takeover', 'REVOKE_MISLABELED_TAKEOVER_DURING')
    receiptsOk(rDuring, s)
    return { before: { outcome: rBefore.outcome, stopReason: rBefore.stopReason, deliveries: 0 }, during: { outcome: rDuring.outcome, stopReason: rDuring.stopReason, stopCategory: rDuring.stopCategory, businessDispatchedCount: rDuring.businessDispatchedCount }, mechanism: 'wire-probe native APP_ACCESS_REVOKED through real dsh-cua NativeClient/access pipeline' }
  })

  await runScenario('S7d-cancellation', '严格取消：等待期取消 cancelled；可取消慢动作在途取消 dispatched-unknown；不可取消慢动作在途完成后如实未知/对账', async () => {
    const ac = new AbortController()
    const gate = afterStep1Then(async () => { ac.abort('caller-cancelled-wait') }, null)
    const r1 = await svcOn.runTwoStep(makeTask({ signal: ac.signal, waitBeforeSecond: waitGate('NEVER_GATE', 3000, 40) }))
    await gate.promise
    let s = await snap()
    check(r1.outcome === 'cancelled' && r1.stopReason === 'task-cancelled' && r1.businessDispatchedCount === 1 && s.deliveries.filter(d => !d.isPeer).length === 1, 'CANCEL_DURING_WAIT_MISMATCH', { outcome: r1.outcome, stop: r1.stopReason, cat: r1.stopCategory, d: s.deliveries.length, reported: r1.businessDispatchedCount })
    check(s.businessArrivals.length === 1 && !r1.notExecutedSteps.includes(1), 'CANCEL_WAIT_STEP2_REACHED_NATIVE_OR_STEP1_UNEXECUTED', { arrivals: s.businessArrivals.length, notExec: r1.notExecutedSteps, reportedSteps: r1.steps.length })
    receiptsOk(r1, s)
    const duringWait = { outcome: r1.outcome, stopReason: r1.stopReason, businessDispatchedCount: r1.businessDispatchedCount, independent: s.deliveries.filter(d => !d.isPeer).length }

    await clearLedger()
    await probeReq('probe:configure', { actionDelayMs: 500, uncancellableActionDelay: false })
    const ac2 = new AbortController()
    const watcher = (async () => {
      for (let i = 0; i < 400; i++) {
        const p = await snap()
        if (p.businessArrivals.length >= 1) { ac2.abort('caller-cancel-slow-action'); return }
        await new Promise(r => setTimeout(r, 8))
      }
      throw new Error('watcher did not see business arrival')
    })()
    const r2 = await svcOn.runTwoStep(makeTask({ signal: ac2.signal }))
    await watcher
    s = await snap()
    const taskDel2 = s.deliveries.filter(d => !d.isPeer).length
    check(r2.outcome === 'dispatched-unknown' && r2.businessDispatchedCount === 0 && r2.unknownBusinessResults > 0 && taskDel2 === 0, 'CANCEL_INFLIGHT_UNKNOWN_NOT_STRICT', { outcome: r2.outcome, reported: r2.businessDispatchedCount, unknown: r2.unknownBusinessResults, taskDel2, steps: r2.steps?.map(x => ({ step: x.step, attempts: x.attempts })), control: s.controlEvents })
    check(r2.inFlightBusinessAtStop === false && !r2.notExecutedSteps.includes(1) && s.businessArrivals.length === 1 && s.vetoes.some(v => v.code === 'NATIVE_CANCELLED'), 'CANCEL_INFLIGHT_NATIVE_STATE_NOT_CONFIRMED', { inFlight: r2.inFlightBusinessAtStop, notExec: r2.notExecutedSteps, arrivals: s.businessArrivals.length, vetoes: s.vetoes })
    receiptsOk(r2, s)
    const duringSlowActionCancellable = { outcome: r2.outcome, businessDispatchedCount: r2.businessDispatchedCount, unknownBusinessResults: r2.unknownBusinessResults, independentDeliveries: taskDel2, unknownOutcomeSteps: r2.unknownOutcomeSteps }

    await clearLedger()
    await probeReq('probe:configure', { actionDelayMs: 500, uncancellableActionDelay: true })
    const ac3 = new AbortController()
    const watcher3 = (async () => {
      for (let i = 0; i < 400; i++) {
        const p = await snap()
        if (p.businessArrivals.length >= 1) { ac3.abort('caller-cancel-uncancellable'); return }
        await new Promise(r => setTimeout(r, 8))
      }
      throw new Error('watcher3 did not see business arrival')
    })()
    const r3 = await svcOn.runTwoStep(makeTask({ signal: ac3.signal }))
    await watcher3
    s = await snap()
    const taskDel3 = s.deliveries.filter(d => !d.isPeer).length
    check(r3.outcome !== 'verified-completed' && r3.outcome !== 'not-executed' && taskDel3 === 1, 'UNCANCELLABLE_SLOW_ACTION_TERMINAL_BAD', { outcome: r3.outcome, stop: r3.stopReason, taskDel3, b: r3.businessDispatchedCount, u: r3.unknownBusinessResults })
    check(r3.businessDispatchedCount <= 1 && r3.unknownBusinessResults >= 1 && r3.businessDispatchedCount + r3.unknownBusinessResults >= 1, 'UNCANCELLABLE_SLOW_COUNT_UNEXPLAINED', { b: r3.businessDispatchedCount, u: r3.unknownBusinessResults, taskDel3 })
    receiptsOk(r3, s)
    return { duringWait, duringSlowActionCancellable, duringSlowActionUncancellable: { outcome: r3.outcome, stopReason: r3.stopReason, businessDispatchedCount: r3.businessDispatchedCount, unknownBusinessResults: r3.unknownBusinessResults, independentDeliveries: taskDel3 } }
  })

  await runScenario('S8-input-busy', '全局输入繁忙：超次数到限不派发不标接管；单次繁忙明确未发后重试成功', async () => {
    await probeReq('probe:configure', { busyCallsRemaining: 3 })
    const r1 = await svcOn.runTwoStep(makeTask({ busyRetry: { maxRetries: 1, delayMs: 30 } }))
    let s = await snap()
    check(r1.stopReason === 'USER_ACTIVE' && r1.stopCategory === 'busy' && r1.busyRefused === true && r1.outcome === 'needs-confirmation' && r1.businessDispatchedCount === 0 && s.deliveries.length === 0, 'BUSY_LIMIT_MISMATCH', { stop: r1.stopReason, cat: r1.stopCategory, outcome: r1.outcome, busy: r1.busyRefused, d: s.deliveries.length })
    check(r1.steps[0].attempts.every(a => a.dispatched === false && a.busy === true), 'BUSY_ATTEMPT_MARKED_DISPATCHED')
    receiptsOk(r1, s)

    await clearLedger()
    await probeReq('probe:configure', { busyCallsRemaining: 1 })
    const r2 = await svcOn.runTwoStep(makeTask({ busyRetry: { maxRetries: 2, delayMs: 30 } }))
    s = await snap()
    const a0 = r2.steps[0].attempts[0], a1 = r2.steps[0].attempts[1]
    check(r2.outcome === 'verified-completed' && r2.steps[0].attempts.length === 2 && a0.dispatched === false && a0.errorCode === 'USER_ACTIVE' && a1.dispatched === true, 'BUSY_RETRY_ONCE_FAILED', r2.steps[0].attempts)
    check(r2.businessDispatchedCount === 2 && s.deliveries.filter(d => !d.isPeer).length === 2, 'BUSY_RETRY_SIDE_EFFECT_COUNT', s.deliveries.length)
    receiptsOk(r2, s)
    return { exhausted: { stopReason: r1.stopReason, stopCategory: r1.stopCategory, outcome: r1.outcome, busyRefused: r1.busyRefused, attempts: r1.steps[0].attempts.map(a => ({ dispatched: a.dispatched, errorCode: a.errorCode, busy: a.busy })) }, retrySucceeded: { outcome: r2.outcome, attempts: r2.steps[0].attempts.map(a => ({ dispatched: a.dispatched, errorCode: a.errorCode })), businessDispatchedCount: r2.businessDispatchedCount } }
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
    check(r2.businessDispatchedCount === 0 && s.deliveries.length === 0 && r2.outcome !== 'verified-completed', 'STALE_ELEMENT_DISPATCHED', { outcome: r2.outcome, d: s.deliveries.length })
    check(r2.steps[0].attempts[0].errorCode === 'ELEMENT_NOT_IN_FRESH_OBSERVATION' && r2.steps[0].attempts[0].dispatched === false, 'STALE_ELEMENT_WRONG_ERROR', r2.steps[0].attempts[0])
    return { forgedSnapshotIgnored: r1.outcome === 'verified-completed', actualSnapshotId: r1.steps[0].attempts[0].snapshotId, staleElement: { stopReason: r2.stopReason, stopCategory: r2.stopCategory, outcome: r2.outcome, errorCode: r2.steps[0].attempts[0].errorCode, deliveries: s.deliveries.length } }
  })

  await runScenario('S10-activity-notice-and-narrow-scope', '不吞宿主原活动提醒；本任务租约期间另一连接在 A(101) setValue 不被阻断且独立账本严格分开', async () => {
    const beforeBridge = (await snap()).takeCalls
    const armed = await armObservedB(15000)
    await bridge.status({ guardId: armed.guardId })
    await bridge.status({ guardId: armed.guardId })
    await bridge.disarm({ guardId: armed.guardId })
    const afterBridge = (await snap()).takeCalls
    check(afterBridge === beforeBridge, 'GUARD_BRIDGE_DRAINED_MODEL_ACTIVITY', { beforeBridge, afterBridge })

    await probeReq('probe:externalTouch', { window: 202 })
    const beforePreStep = (await snap()).takeCalls
    const decision = await root.waterfall('agent/pre-step', { agent, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages: [] }))
    const afterPreStep = (await snap()).takeCalls
    const msgText = JSON.stringify(decision?.messages ?? [])
    check(afterPreStep > beforePreStep && Array.isArray(decision?.messages) && decision.messages.length > 0, 'PRE_STEP_ACTIVITY_REMINDER_LOST', { beforePreStep, afterPreStep, messages: msgText.slice(0, 300) })

    await clearLedger()
    const rawPeerA = rawClient(router.openChannel('s10-peer-a-' + Date.now()))
    let peerOut = null
    const gate = afterStep1Then(async () => {
      const ga = await rawPeerA.send('getApp', { selector: 'probeAppA' })
      const lw = await rawPeerA.send('listWindows', { appHandle: ga.result.appHandle })
      const gs = await rawPeerA.send('getState', { appHandle: ga.result.appHandle, windowId: '101' })
      const sv = await rawPeerA.send('setValue', { appHandle: ga.result.appHandle, windowId: '101', elementId: '1/1/101', value: 'PEER_A_OK', snapshotId: gs.result.snapshotId })
      peerOut = { gaOk: !ga.error, listCount: Array.isArray(lw.result) ? lw.result.length : 0, sv }
    }, 'GATE_DONE', 40)
    const report = await svcOn.runTwoStep(makeTask({ waitBeforeSecond: waitGate('GATE_DONE') }))
    await gate.promise
    const s = await snap()
    rawPeerA.entry.close()
    check(report.outcome === 'verified-completed' && report.businessDispatchedCount === 2, 'NARROW_SCOPE_MAIN_TASK_FAILED', { outcome: report.outcome, stop: report.stopReason })
    check(peerOut && peerOut.gaOk && peerOut.sv && !peerOut.sv.error && peerOut.sv.result.dispatched === true, 'PEER_A_SETVALUE_BLOCKED_OR_FAILED', peerOut)
    const bTaskDel = s.deliveries.filter(d => d.isPeer !== true)
    const aPeerDel = s.deliveries.filter(d => d.isPeer === true && Number(d.windowId) === 101)
    check(bTaskDel.length === 2 && bTaskDel.every(d => Number(d.windowId) === 202), 'S10_TASK_B_DELIVERY_COUNT_WRONG', bTaskDel)
    check(aPeerDel.length === 1 && aPeerDel[0].text === 'PEER_A_OK' && aPeerDel[0].dispatchAt >= bTaskDel[0].dispatchAt, 'S10_PEER_A_DELIVERY_LEDGER_WRONG', aPeerDel)
    const m = receiptsOk(report, s)
    return { takeCallsUnchangedByGuardStatus: afterBridge === beforeBridge, preStepTakeCallsDelta: afterPreStep - beforePreStep, taskOutcome: report.outcome, taskBDeliveries: bTaskDel.length, peerADeliveries: aPeerDel.length, peerAIsPeer: aPeerDel[0].isPeer, peerValue: aPeerDel[0].text, metrics: m }
  })

  await runScenario('S11-dialog-only-and-unrelated-dialog', '弹窗三对照：归属 203 仅出现未激活(dialog-shown 让权、前台不变) vs 无关 301 弹窗不阻断', async () => {
    const fgInitial = (await snap()).foregroundRoot
    const gate = afterStep1Then(() => probeReq('probe:showDialog', { window: 203 }), 'GATE_DONE', 80)
    const rA = await svcOn.runTwoStep(makeTask({ waitBeforeSecond: waitGate('GATE_DONE') }))
    await gate.promise
    const sA = await snap()
    check(rA.stopReason === 'dialog-shown' && rA.stopCategory === 'dialog-shown' && rA.outcome === 'yielded' && rA.stopReason !== 'user-takeover', 'DIALOG_ONLY_STOP_MISMATCH', { stop: rA.stopReason, cat: rA.stopCategory, outcome: rA.outcome })
    check(sA.foregroundRoot === fgInitial && sA.interventions.length === 0, 'DIALOG_ONLY_CHANGED_FOREGROUND_OR_TOUCH', { fg: sA.foregroundRoot, fgInitial, iv: sA.interventions.length })
    const mA = receiptsOk(rA, sA, { expectDialogOnly: true })

    await clearLedger()
    const gateB = afterStep1Then(() => probeReq('probe:showDialog', { window: 301 }), 'GATE_DONE', 80)
    const rB = await svcOn.runTwoStep(makeTask({ waitBeforeSecond: waitGate('GATE_DONE') }))
    await gateB.promise
    const sB = await snap()
    check(rB.outcome === 'verified-completed' && rB.stopReason === null && sB.dialogEvents.some(d => Number(d.windowHwnd) === 301) && sB.foregroundRoot === fgInitial, 'UNRELATED_DIALOG_BLOCKED_TASK', { outcome: rB.outcome, stop: rB.stopReason, dlg: sB.dialogEvents.length })
    const mB = receiptsOk(rB, sB)
    return { ownedDialogOnly: { stopReason: rA.stopReason, stopCategory: rA.stopCategory, outcome: rA.outcome, foregroundRootBefore: fgInitial, foregroundRootAfter: sA.foregroundRoot, independentSideEffects: mA.independentTaskSideEffectCount }, unrelatedDialog301: { outcome: rB.outcome, businessDispatchedCount: rB.businessDispatchedCount, dialogLogged: true, independentSideEffects: mB.independentTaskSideEffectCount } }
  })

  await runScenario('S12-target-and-outside-guard-fail-closed', '目标解析零默认窗口（缺/空/坏/未知/未观察 windowId 全拒）；持租约连接打守卫外目标原生拒、无租约连接不受阻', async () => {
    const rawTargetEntry = router.openChannel('s12-target-' + Date.now())
    const rawTarget = rawClient(rawTargetEntry)
    const ga = await rawTarget.send('getApp', { selector: 'probeAppB' })
    check(!ga.error, 'S12_RAW_GETAPP_FAILED', ga)
    const badCases = [
      { label: 'missing', params: { appHandle: 'appB', elementId: '1/2/101', value: 'SHOULD_NOT_WRITE' }, expect: ['INVALID_ARGUMENT'] },
      { label: 'empty', params: { appHandle: 'appB', windowId: '', elementId: '1/2/101', value: 'SHOULD_NOT_WRITE' }, expect: ['INVALID_ARGUMENT'] },
      { label: 'non-numeric', params: { appHandle: 'appB', windowId: 'abc', elementId: '1/2/101', value: 'SHOULD_NOT_WRITE' }, expect: ['INVALID_ARGUMENT'] },
      { label: 'zero', params: { appHandle: 'appB', windowId: '0', elementId: '1/2/101', value: 'SHOULD_NOT_WRITE' }, expect: ['INVALID_ARGUMENT'] },
      { label: 'unknown-window', params: { appHandle: 'appB', windowId: '999', elementId: '1/2/101', value: 'SHOULD_NOT_WRITE' }, expect: ['WINDOW_CHANGED', 'INVALID_ARGUMENT'] },
      { label: 'known-but-unobserved-301', params: { appHandle: 'appB', windowId: '301', elementId: '1/3/301', value: 'SHOULD_NOT_WRITE' }, expect: ['WINDOW_CHANGED', 'INVALID_ARGUMENT'] },
    ]
    const badResults = []
    for (const bc of badCases) {
      const res = await rawTarget.send('setValue', bc.params)
      check(res.error && bc.expect.includes(res.error.code) && !res.result, 'S12_BAD_TARGET_ACCEPTED_OR_WRONG_CODE', { label: bc.label, res, expect: bc.expect })
      badResults.push({ label: bc.label, errorCode: res.error.code })
    }
    const sA = await snap()
    check(sA.businessArrivals.length === 0 && sA.deliveries.length === 0 && sA.vetoes.length === 0, 'S12_BAD_TARGET_REACHED_BUSINESS_OR_PERFORM', { arrivals: sA.businessArrivals, deliveries: sA.deliveries.length })
    rawTargetEntry.close()

    // 让主连接暂时切到 appA，确保 rawB 是 appB+202 的唯一已观察授权连接并持有租约。
    const swA = await callMainCua('getApp', { selector: 'probeAppA' }, 's12-to-a')
    check(!swA.isError, 'S12_MAIN_SWITCH_TO_A_FAILED', swA)
    const rawBEntry = router.openChannel('s12-rawb-' + Date.now())
    const rawB = rawClient(rawBEntry)
    const rawPeerEntry = router.openChannel('s12-peer-' + Date.now())
    const rawPeer = rawClient(rawPeerEntry)
    try {
      await rawB.send('getApp', { selector: 'probeAppB' })
      await rawB.send('listWindows', { appHandle: 'appB' })
      const gsB = await rawB.send('getState', { appHandle: 'appB', windowId: '202' })
      check(gsB.result && gsB.result.windowId === '202', 'S12_RAWB_GETSTATE_FAILED', gsB)
      const old = await rawB.send('armBatchGuard', { appHandle: 'appB', windowId: '202', snapshotId: 'stale', durationMs: 20000 })
      check(old.error?.code === 'STALE_SNAPSHOT', 'STALE_BINDING_ACCEPTED', old)
      const arm = await rawB.send('armBatchGuard', { appHandle: 'appB', windowId: '202', snapshotId: gsB.result.snapshotId, durationMs: 20000 })
      check(!arm.error && arm.result.active === true && arm.result.windowId === '202', 'S12_RAWB_ARM_FAILED', arm)
      const outside = await rawB.send('setValue', { appHandle: 'appB', windowId: '301', elementId: '1/3/301', value: 'OUTSIDE_SCOPE_301', snapshotId: gsB.result.snapshotId })
      check(outside.error && (outside.error.code === 'BATCH_GUARD_STOPPED' || String(outside.error.message).includes('BATCH_GUARD_STOPPED')) && String(outside.error.message).includes('target-outside-guard-scope'), 'S12_OUTSIDE_GUARD_TARGET_NOT_BLOCKED', outside)
      // 同一窗口 202 上，守卫连接对窗内节点写入仍允许（对照：拒绝的是窗 301 不在保护范围，而非连接失效）。
      const inside = await rawB.send('setValue', { appHandle: 'appB', windowId: '202', elementId: '1/2/101', value: 'INSIDE_SCOPE_202', snapshotId: gsB.result.snapshotId })
      check(!inside.error && inside.result.dispatched === true, 'S12_INSIDE_GUARD_TARGET_UNEXPECTEDLY_BLOCKED', inside)
      // 另一无租约连接对非本租约目标 301 的写入不被本租约阻断。
      await rawPeer.send('getApp', { selector: 'probeAppB' })
      await rawPeer.send('listWindows', { appHandle: 'appB' })
      const gsP = await rawPeer.send('getState', { appHandle: 'appB', windowId: '301' })
      const peerWrite = await rawPeer.send('setValue', { appHandle: 'appB', windowId: '301', elementId: '1/3/301', value: 'PEER_301_OK', snapshotId: gsP.result.snapshotId })
      check(!peerWrite.error && peerWrite.result.dispatched === true, 'S12_PEER_CONNECTION_BLOCKED_BY_OTHER_LEASE', peerWrite)
      const dis = await rawB.send('disarmBatchGuard', { guardId: arm.result.guardId })
      check(!dis.error, 'S12_RAWB_DISARM_FAILED', dis)
      const sB = await snap()
      check(sB.deliveries.filter(d => d.text === 'OUTSIDE_SCOPE_301').length === 0, 'S12_OUTSIDE_VALUE_DELIVERED', sB.deliveries)
      check(sB.deliveries.filter(d => d.text === 'INSIDE_SCOPE_202').length === 1 && sB.deliveries.filter(d => d.text === 'PEER_301_OK').length === 1, 'S12_CONTROL_WRITES_COUNT_WRONG', sB.deliveries.map(d => ({ t: d.text, w: d.windowId, p: d.isPeer })))
      check(sB.vetoes.some(v => String(v.reason).includes('target-outside-guard-scope')), 'S12_NATIVE_VETO_LOG_MISSING', sB.vetoes)
      return { badTargetCases: badResults, badTargetBusinessArrivals: 0, badTargetDeliveries: 0, leaseOutsideTargetRejected: outside.error.message, inScopeLeaseWriteDispatched: inside.result.dispatched, peerConnection301Dispatched: peerWrite.result.dispatched, taskDeliveriesToOutside: 0 }
    } finally {
      rawBEntry.close(); rawPeerEntry.close()
      const swB = await callMainCua('getApp', { selector: 'probeAppB' }, 's12-restore-b')
      await callMainCua('listWindows', { appHandle: 'appB' }, 's12-restore-list')
      check(!swB.isError, 'S12_MAIN_RESTORE_B_FAILED', swB)
    }
  })

  await runScenario('S13-lease-reentry-after-stop-and-expiry', '租约停止后未显式 disarm 即可重入新租约；1s 到期 monitor-expired 后再次 arm 成功', async () => {
    const a1 = await armObservedB(30000)
    check(a1.active && !a1.stopped, 'S13_FIRST_ARM_NOT_ACTIVE', a1)
    await probeReq('probe:externalTouch', { window: 202 })
    const st1 = await bridge.status({ guardId: a1.guardId })
    check(st1 && st1.stopped === true && st1.active === false && st1.stopReason === 'user-takeover', 'S13_TOUCH_DID_NOT_STOP_LEASE', st1)
    const afterStopSnap = await snap()
    check(afterStopSnap.guardHasActiveLeases === false, 'S13_ACTIVE_LEASE_REMAINS_AFTER_STOP')

    const a2 = await armObservedB(30000)
    check(a2.active && !a2.stopped && a2.guardId !== a1.guardId, 'S13_REENTRY_AFTER_STOP_FAILED', { g1: a1.guardId, g2: a2.guardId, active: a2.active })
    await bridge.disarm({ guardId: a2.guardId })

    const a3 = await armObservedB(1000)
    check(a3.active, 'S13_SHORT_ARM_NOT_ACTIVE')
    await new Promise(r => setTimeout(r, 1250))
    const st3 = await bridge.status({ guardId: a3.guardId })
    check(st3 && st3.stopped === true && st3.active === false && st3.stopReason === 'monitor-expired', 'S13_LEASE_NOT_EXPIRED_ON_STATUS', st3)
    const expSnap = await snap()
    check(expSnap.guardHasActiveLeases === false, 'S13_EXPIRED_LEASE_STILL_ACTIVE')
    const a4 = await armObservedB(30000)
    check(a4.active && a4.guardId !== a3.guardId, 'S13_REENTRY_AFTER_EXPIRY_FAILED')
    await bridge.disarm({ guardId: a4.guardId })
    return { touchStop: { guardIdChanged: a2.guardId !== a1.guardId, stopReason: st1.stopReason, activeLeasesAfterStop: afterStopSnap.guardHasActiveLeases }, expiry: { stopReason: st3.stopReason, reentryActive: a4.active, activeLeasesAfterCleanup: (await snap()).guardHasActiveLeases } }
  })

  await runScenario('S14-router-close-and-reconnect', 'router close 回收探针 SimClient 并触发 OnConnectionClosed(connection-closed)；同 key 重连新连接与重 arm 成功', async () => {
    const key = 's14-dedicated-' + Date.now()
    const e1 = router.openChannel(key)
    const c1 = rawClient(e1)
    const ga1 = await c1.send('getApp', { selector: 'probeAppA' })
    const gs1 = await c1.send('getState', { appHandle: ga1.result.appHandle, windowId: '101' })
    check(gs1.result && gs1.result.windowId === '101', 'S14_INITIAL_OBSERVE_FAILED', gs1)
    const arm1 = await c1.send('armBatchGuard', { appHandle: 'appA', windowId: '101', snapshotId: gs1.result.snapshotId, durationMs: 30000 })
    check(!arm1.error && arm1.result.active === true, 'S14_INITIAL_ARM_FAILED', arm1)
    const beforeClose = await snap()
    e1.close()
    let afterClose = null
    for (let i = 0; i < 50; i++) {
      afterClose = await snap()
      if (afterClose.closedConnectionCount >= beforeClose.closedConnectionCount + 1) break
      await new Promise(r => setTimeout(r, 20))
    }
    check(afterClose.closedConnectionCount === beforeClose.closedConnectionCount + 1 && afterClose.liveConnectionCount === beforeClose.liveConnectionCount - 1, 'S14_PROBE_SIMCLIENT_NOT_RECLAIMED', { before: { live: beforeClose.liveConnectionCount, closed: beforeClose.closedConnectionCount }, after: { live: afterClose.liveConnectionCount, closed: afterClose.closedConnectionCount } })
    check(afterClose.guardHasActiveLeases === false, 'S14_LEASE_ACTIVE_AFTER_CONNECTION_CLOSE')
    const st = await bridge.status({ guardId: arm1.result.guardId })
    check(st && st.stopped === true && st.active === false && st.stopReason === 'connection-closed', 'S14_ON_CONNECTION_CLOSED_NOT_TRIPPED', st)
    let oldRejected = false
    try { await c1.send('getState', { appHandle: 'appA', windowId: '101' }) } catch { oldRejected = true }
    check(oldRejected, 'S14_CLOSED_CHANNEL_ACCEPTED_SEND')

    const e2 = router.openChannel(key)
    const c2 = rawClient(e2)
    try {
      check(e2 !== e1 && !e2.closed && e1.closed, 'S14_ROUTER_DID_NOT_CREATE_FRESH_ENTRY_FOR_SAME_KEY')
      const ga2 = await c2.send('getApp', { selector: 'probeAppA' })
      check(!ga2.error && ga2.result.appHandle === 'appA', 'S14_RECONNECTED_GETAPP_FAILED', ga2)
      const gs2 = await c2.send('getState', { appHandle: 'appA', windowId: '101' })
      check(gs2.result && gs2.result.snapshotId !== gs1.result.snapshotId, 'S14_RECONNECTED_GETSTATE_FAILED', gs2)
      const arm2 = await c2.send('armBatchGuard', { appHandle: 'appA', windowId: '101', snapshotId: gs2.result.snapshotId, durationMs: 30000 })
      check(!arm2.error && arm2.result.active === true && arm2.result.guardId !== arm1.result.guardId, 'S14_REARM_AFTER_RECONNECT_FAILED', arm2)
      const dis2 = await c2.send('disarmBatchGuard', { guardId: arm2.result.guardId })
      check(!dis2.error, 'S14_RECONNECTED_DISARM_FAILED', dis2)
      return { liveBefore: beforeClose.liveConnectionCount, liveAfterClose: afterClose.liveConnectionCount, closedBefore: beforeClose.closedConnectionCount, closedAfter: afterClose.closedConnectionCount, stopReasonAfterClose: st.stopReason, oldChannelRejectedAfterClose: oldRejected, reconnectedSameKeyFreshChannel: true, rearmNewGuardIdDifferent: arm2.result.guardId !== arm1.result.guardId }
    } finally { e2.close() }
  })

  await runScenario('S15-isolated-request', '候选请求通过原宿主程序执行后才接入；重放与普通写入均拒绝', async () => {
    const id = 'rc4-00000000-0000'
    const seed = await callProgram("globalThis.lab05B = {app:{appHandle:'appB'},win:{windowId:'202'}};", 'seed-05')
    check(!seed.isError, 'SEED_FAILED')
    let saved, stages = []
    plusBundle.installGuard05Request(root, bridge, {
      id, prepare(state) {
        check(state.windowId === '202' && state.appHandle === 'appB', 'ACTUAL_OBSERVATION_REQUIRED')
        return { elementId: '1/2/101', foreground: 101 }
      },
      async beforeWrite({ index, state, params }) {
        const ledger = await snap()
        check(ledger.deliveries.length === index && state.snapshotId === params.snapshotId, 'RECEIPT_GATE')
        if (lostReceipt && index === 1) throw new Error('first fixture receipt missing')
        stages.push(index)
      },
      save(report) { saved = report },
    })
    const { code, description } = plusBundle.guard05Command(id)
    const request = async n => (await root.tools.execute({ calls: [{ id: 'cua-mcp-' + n, name: programTool, arguments: JSON.stringify({ code, description }) }], agent, signal: AbortSignal.timeout(15000) })).results[0].result
    const result = await request(81)
    if (lostReceipt) {
      check(result.isError && saved?.stopReason === 'CANDIDATE_EVIDENCE_MISMATCH' && saved.guardDisarmed && stages.join() === '0', 'MISSING_RECEIPT_NOT_STOPPED', { error: result.error, reason: saved?.stopReason, stages })
    } else {
      check(!result.isError && saved?.outcome === 'verified-completed' && saved.guardDisarmed && stages.join() === '0,1', 'ISOLATED_BATCH_FAILED', { error: result.error, reason: saved?.stopReason, stages })
    }
    check((await request(82)).isError, 'REPLAY_ACCEPTED')
    const plain = await callMainCua('setValue', { appHandle: 'appB', windowId: '202', elementId: '1/2/101', value: 'unguarded' }, 'deny-plain')
    const ledger = await snap()
    const values = ['g05-' + id + '-1', 'g05-' + id + '-2'].slice(0, lostReceipt ? 1 : 2)
    check(plain.isError && ledger.businessArrivals.length === values.length && ledger.deliveries.map(d => d.text).join() === values.join(), 'UNGUARDED_FALLBACK', ledger.deliveries)
    return { stages, replayRejected: true }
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
