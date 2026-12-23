#!/usr/bin/env node
// 01 基线离线判读、预登记封存、任务包契约生成入口。
// 安全边界：本文件不启动任何子进程、不安装插件、不驱动桌面、不处理应用授权，也不读任何个人会话目录。
// 实机执行须由既有获批实验控制器消费 task-package.json 并交回契约要求的原始回执后，离线 analyze / compare 复算。
import { readFileSync, writeFileSync, existsSync, mkdirSync, utimesSync } from 'node:fs'
import { zstdCompressSync } from 'node:zlib'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { makeTaskCard, SCENARIOS } from './tasks.mjs'
import { BASELINE_ENV, createProtocol, sealProtocol, verifyProtocol } from './protocol.mjs'
import { assessEvidence } from './judge.mjs'
import { extractTiming } from './extract.mjs'
import { summarizeRuns, compareScenarios } from './compare.mjs'
import { startDocSite, snapshotDownloadDir, snapshotPreexisting } from './fixtures.mjs'
import { makePdfBuffer } from './pdf.mjs'

const readJson = p => JSON.parse(readFileSync(p, 'utf8'))

function findSessionLog(runDir) {
  for (const name of ['session.v4.jsonl.zstd', 'session.v4.jsonl', 'session.jsonl', 'session.json']) {
    const p = join(runDir, name)
    if (existsSync(p)) return readFileSync(p)
  }
  return null
}

function findHeadlessJson(runDir) {
  for (const name of ['host.jsonl', 'headless.jsonl']) {
    const p = join(runDir, name)
    if (existsSync(p)) return readFileSync(p, 'utf8')
  }
  return null
}

/**
 * 离线分析一个 run 目录：只读目录内的原始 card/receipt/identity/会话日志/host.jsonl。
 * 永不读取已有 analysis.json；每次重新计算独立判读、证据门禁与计时。
 */
export function analyzeRunDirectory(runDir, { protocol } = {}) {
  assert.ok(protocol, 'analyzeRunDirectory 需要已封存 protocol')
  verifyProtocol(protocol)
  const card = readJson(join(runDir, 'card.json'))
  const receipt = readJson(join(runDir, 'receipt.json'))
  const identity = readJson(join(runDir, 'identity.json'))
  const sessionLog = findSessionLog(runDir)
  const headlessJson = findHeadlessJson(runDir)
  if (sessionLog === null && headlessJson === null) throw new Error('runDir 缺少本轮会话日志与 host.jsonl: ' + runDir)

  const dedicatedRequests = Number.isSafeInteger(receipt.telemetry?.dedicatedRequests) && receipt.telemetry.dedicatedRequests >= 0
    ? receipt.telemetry.dedicatedRequests : undefined
  const timing = extractTiming(
    sessionLog !== null
      ? { sessionLog, ...(headlessJson !== null ? { headlessJson } : {}), roundStartedAtMs: receipt.roundStartedAtMs, roundEndedAtMs: receipt.roundEndedAtMs, timedOut: receipt.stoppedBy === 'timeout', ...(dedicatedRequests !== undefined ? { dedicatedRequests } : {}) }
      : { headlessJson, roundStartedAtMs: receipt.roundStartedAtMs, roundEndedAtMs: receipt.roundEndedAtMs },
  )
  const assessment = assessEvidence({
    card, receipt, identity, protocol, timing,
    sessionEvidence: { present: sessionLog !== null },
  })
  const run = {
    scenario: card.kind,
    side: identity.side ?? 'baseline',
    round: receipt.round ?? 1,
    slot: receipt.slot ?? null,
    pairKey: receipt.pairKey ?? null,
    runDir: resolve(runDir),
    plusCommit: identity.plusCommit ?? null,
    provenance: assessment.provenance,
    protocolSha256: protocol.seal.sha256,
    evidenceComplete: assessment.evidenceComplete,
    usableAsMeasuredBaseline: assessment.usableAsMeasuredBaseline,
    taskSuccess: assessment.taskSuccess,
    resultPass: assessment.result.pass,
    timedOut: assessment.timedOut,
    stoppedBy: assessment.stoppedBy,
    validity: assessment.validity,
    endToEndMs: timing.endToEndMs,
    completeInstructionMsList: timing.steps.map(s => s.completeInstructionMs).filter(Number.isFinite),
    mainAuxRequests: timing.models.mainAuxRequests ?? null,
    dedicatedRequests: timing.models.dedicated ?? null,
    totalRequests: timing.models.totalRequests ?? null,
    totalRequestsComplete: timing.models.totalRequestsComplete === true,
  }
  return { schemaVersion: 1, cardKind: card.kind, card, assessment, timing, run }
}

/**
 * 生成无副作用、纯数据的实验任务包（内存对象）：交给既有获批实验控制器执行。
 * 包内不含任何可执行脚本、profile 安装步骤、自动授权逻辑或宿主命令行。
 */
export function createTaskPackage({ protocol, scenario, slot = null, roundToken, round = 1, side = 'baseline' } = {}) {
  verifyProtocol(protocol)
  if (slot !== null) {
    const found = protocol.slots.find(s => s.slot === slot)
    if (!found) throw new Error('协议中不存在预登记 slot: ' + slot)
    scenario = found.scenario
    round = found.round
    side = found.side
  }
  if (!SCENARIOS.includes(scenario)) throw new Error('scenario 必须是 F/D0/D1 或提供有效 --slot')
  if (!Number.isSafeInteger(round) || round < 1) throw new Error('round 必须是正整数')
  if (typeof roundToken !== 'string' || !/^[A-Za-z0-9-]{4,64}$/.test(roundToken)) throw new Error('roundToken 必须是 4-64 位字母数字连字符')
  const isBaseline = side === 'baseline'
  const commit = isBaseline ? protocol.baseline.plusCommit : protocol.candidateCommit
  if (!commit) throw new Error('协议未封存对应 side 的提交，不能生成该侧任务包')
  const requiredInputs = scenario === 'F'
    ? ['roundToken', 'windowTitle']
    : (scenario === 'D0'
      ? ['roundToken', 'docNumbers', 'downloadDir', 'expectedDocs', 'pageUrls']
      : ['roundToken', 'docNumbers', 'downloadDir', 'expectedDocs', 'indexUrl'])

  return {
    schemaVersion: 1,
    kind: 'v030-fast-control-baseline-task-package',
    scenario, round, side, slot, roundToken,
    protocolSha256: protocol.seal.sha256,
    environment: {
      machineRequirement: 'DSH-CUA-WIN11（由既有获批实验控制器按规格 E 做 Doctor/独占/解锁预检；本包不执行预检）',
      dshVersion: protocol.baseline.dshVersion,
      plusVersion: isBaseline ? protocol.baseline.plusVersion : null,
      plusCommit: commit,
      providerEntry: protocol.baseline.providerEntry,
      systemInput: false,
      sessionLocked: false,
    },
    model: protocol.model,
    timeouts: protocol.timeouts,
    warmPolicy: protocol.warmPolicy,
    budget: {
      ...protocol.preregistration.costCap,
      enforcedByController: true,
      rule: '由既有实验控制器在执行前后核对 token/费用预算、超时和预检；超限立即停止后续批次并保留失败回执',
    },
    task: {
      cardFactory: 'bench/fast-control/baseline/tasks.mjs#makeTaskCard',
      cardArguments: { kind: scenario, roundToken, timeoutMs: protocol.timeouts.taskMs },
      requiredInputs,
      goalRule: '向两侧提供同等完整目标，不人为限制旧版一步一次模型；提示词由任务卡生成后交控制器原样提交，不拼接额外诱导',
    },
    fixturePlan: scenario === 'F'
      ? { target: '独立 WinForms Fixture.cs 窗口（可用 bench/fast-control/baseline/fixtures.mjs 的 startWinFormsTarget）', expectedSource: '靶子 stdout 的 TextChanged / Click 事件与终值 state' }
      : { target: '本轮本地 loopback 测试站 + 本轮独立浏览器窗口 + 本轮临时下载目录（可用 fixtures.mjs 的 startDocSite）', expectedSource: '下载目录真实文件字节与站点请求日志', faultInjectionNote: '负例故障样本只在任务卡/预登记中声明，不混进正常样本分母' },
    receiptContract: {
      requiredFiles: [
        'card.json（本轮 makeTaskCard 生成的原始任务卡，含 cardSha256）',
        'receipt.json（独立靶子/目录回执，provenance 必须为 measured）',
        'identity.json（版本、Plus 提交、唯一提供方路径与 systemInput/sessionLocked 实测回执、模型信息）',
        'session.v4.jsonl.zstd 或 session.v4.jsonl（本轮隔离 DSH_HOME 下真实持久会话日志；只有 host.jsonl 会判证据不足）',
      ],
      optionalFiles: ['host.jsonl（--json NDJSON 输出，提供时用于与持久会话日志交叉核对 sessionId 与结束 reason）'],
      prohibitedInputs: ['analysis.json（这是离线分析派生产物；analyze/compare 一律忽略，每次从上述原始文件重新复算）', '任何本机个人/历史会话日志（必须为本轮新起隔离 DSH_HOME 产生的会话）'],
      receiptFields: {
        provenance: '固定 "measured"；离线回放只能用 "replay" 且不能进 measured 汇总',
        round: '整数轮次（对应协议 slot.round），同一场景同一侧不可重复',
        stoppedBy: 'null | "timeout" | "cancelled" | 其他停止原因字符串',
        roundStartedAtMs: '本轮开始墙钟毫秒',
        F: 'title、state、events（Fixture.cs 原始 stdout 解析结果）',
        D: 'preexisting（轮前快照）、files（[{ name, mtimeMs, data: <base64> }]）、pageEvents（站点请求日志）',
        grants: '控制器真实授权问答摘要（仅类别/决策/测试应用标记与时间，不记私人内容）',
        telemetry: '可选 { dedicatedRequests: 非负整数, source: 遥测来源说明 }；专用模型关闭且经控制器核实才填 0，未知时省略（省略则 totalRequestsComplete=false，不可判请求达标）',
      },
      identityFields: 'side、plusCommit（必须与该侧封存提交一致）、dshVersion、plusVersion、provider{entryId,uniqueServer,helperPath,expectedHelperPath,systemInput,sessionLocked,windowsProviderCount}、model',
      cleanupRule: 'cleanup.cleaned 必须 true 且 cleanup.remaining 必须是显式空数组 []（非空或未提供 remaining 一律判 evidence_insufficient）',
    },
    openGaps: [
      '本任务包尚未绑定任何具体实验控制器（未接入执行通道）；需负责人指定既有获批控制器及其预检/构建清单/预算执行方式',
      '控制器的 Plus v0.2.2 (e417c971...) 隔离构建与真实模型预算仍需单独授权与实测核对',
    ],
  }
}

export function writeTaskPackage(pkg, outDir) {
  if (!pkg || pkg.kind !== 'v030-fast-control-baseline-task-package') throw new Error('不是有效的基线任务包对象')
  const dir = resolve(outDir)
  if (existsSync(dir)) throw new Error('任务包输出目录已存在，拒绝覆盖: ' + dir)
  mkdirSync(dir, { recursive: true })
  const file = join(dir, 'task-package.json')
  writeFileSync(file, JSON.stringify(pkg, null, 2) + '\n')
  return file
}

function parseArgs(argv) {
  const flags = new Set(['force', 'approved-budget'])
  const out = { _: [], baseline: [], candidate: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith('--')) { out._.push(a); continue }
    const key = a.slice(2)
    if (flags.has(key)) { out[key] = true; continue }
    const val = argv[++i]
    if (val === undefined) throw new Error('参数缺少值: --' + key)
    if (key === 'baseline') out.baseline.push(val)
    else if (key === 'candidate') out.candidate.push(val)
    else out[key] = val
  }
  return out
}

function must(args, names) {
  for (const n of names) if (!args[n]) throw new Error('缺少必填参数 --' + n)
}

function sealCommand(args) {
  if (!args.out) throw new Error('缺少必填参数 --out')
  const file = join(resolve(args.out), 'protocol.json')
  if (existsSync(file) && !args.force) throw new Error('协议文件已存在，拒绝覆盖：' + file)
  must(args, ['provider', 'model', 'max-tokens'])
  const costCap = { maxTotalTokens: Number(args['max-tokens']), currency: args.currency ?? 'CNY', approvedBudget: Boolean(args['approved-budget']) }
  if (args['max-cost']) costCap.maxCostAmount = Number(args['max-cost'])
  const protocol = sealProtocol(createProtocol({
    model: { provider: args.provider, model: args.model, reasoningEffort: args.effort ?? null },
    candidateCommit: args['candidate-commit'] ?? null,
    pairsPerScenario: args.pairs ? Number(args.pairs) : 30,
    costCap,
  }))
  mkdirSync(resolve(args.out), { recursive: true })
  writeFileSync(file, JSON.stringify(protocol, null, 2) + '\n')
  console.log(JSON.stringify({ file, sha256: protocol.seal.sha256 }))
}

function analyzeCommand(args) {
  must(args, ['protocol', 'run'])
  const protocol = readJson(resolve(args.protocol))
  const report = analyzeRunDirectory(resolve(args.run), { protocol })
  const outFile = args.out ? resolve(args.out) : join(resolve(args.run), 'analysis.json')
  writeFileSync(outFile, JSON.stringify(report, null, 2) + '\n')
  const a = report.assessment
  console.log(`analysis.json 已写入（派生产物，不作为 compare 输入）：${outFile}\n场景=${report.cardKind} provenance=${a.provenance} 独立结果通过=${a.result.pass} 证据完整=${a.evidenceComplete} taskSuccess=${a.taskSuccess} validity=${a.validity} endToEndMs=${report.timing.endToEndMs} 主辅已知请求=${report.run.mainAuxRequests} 总请求完整=${report.run.totalRequestsComplete}`)
  if (a.provenance !== 'measured') console.log('提示：本报告为回放/非实测来源，不计入实测基线。')
}

function loadRunRecordFresh(dir, protocol) {
  // 永远从原始 card/receipt/identity/会话日志复算，绝不读取缓存 analysis.json
  return analyzeRunDirectory(resolve(dir), { protocol }).run
}

function compareCommand(args) {
  must(args, ['protocol'])
  const protocol = readJson(resolve(args.protocol))
  verifyProtocol(protocol)
  const prov = args.provenance ?? 'measured'
  const bDirs = args.baseline.flatMap(x => x.split(','))
  const cDirs = args.candidate.flatMap(x => x.split(','))
  if (!bDirs.length) throw new Error('compare 至少需要 --baseline <dir>')
  const bRuns = bDirs.map(d => loadRunRecordFresh(d, protocol))
  if (prov !== 'measured') {
    if (cDirs.length) throw new Error('回放样本不能进行 measured 同期对照（provenance=' + prov + '）')
    const summary = summarizeRuns(bRuns, { expectedProvenance: prov })
    console.log(JSON.stringify({ provenance: prov, note: '回放样本汇总，不是实测基线', scenarios: summary }, null, 2))
    return
  }
  for (const r of bRuns) {
    if (r.side !== 'baseline') throw new Error('混侧记录：--baseline 中混入 side=' + r.side)
    if (r.plusCommit !== protocol.baseline.plusCommit) throw new Error('基线修订与协议不符：' + r.plusCommit)
    if (r.protocolSha256 !== protocol.seal.sha256) throw new Error('运行协议哈希不一致')
  }
  if (cDirs.length) {
    const cRuns = cDirs.map(d => loadRunRecordFresh(d, protocol))
    console.log(JSON.stringify(compareScenarios(bRuns, cRuns, { protocol }), null, 2))
  } else {
    const summary = summarizeRuns(bRuns, { expectedProvenance: 'measured' })
    console.log(JSON.stringify({ provenance: 'measured', protocolSha256: protocol.seal.sha256, scenarios: summary, note: '单侧基线汇总；同期对照须重跑两侧并使用 compareScenarios' }, null, 2))
  }
}

// —— 离线小样本自检（纯回放合成样本，不触碰桌面或个人会话） ——
async function runSelfCheck(outDir) {
  const dir = resolve(outDir)
  if (existsSync(dir)) throw new Error('self-check 输出目录已存在，请换一个空路径: ' + dir)
  mkdirSync(dir, { recursive: true })
  const protocol = sealProtocol(createProtocol({
    model: { provider: 'provReplay', model: 'modelReplay', reasoningEffort: 'low' },
    costCap: { maxTotalTokens: 500000 }, pairsPerScenario: 2,
  }))
  const identity = {
    side: 'baseline', dshVersion: '0.3.0-rc.4', plusVersion: '0.2.2', plusCommit: BASELINE_ENV.plusCommit,
    provider: { entryId: 'cua-plus-windows', uniqueServer: true, helperPath: 'C:/replay/plus/h.exe', expectedHelperPath: 'C:/replay/plus/h.exe', systemInput: false, sessionLocked: false, windowsProviderCount: 1 },
    model: protocol.model,
  }
  const makeSession = (id, turnTimes, extraLines = []) => {
    const evs = [
      { type: 'session', version: 4, id, createdAt: 1_800_000_000_000, cwd: dir, agentPreset: 'ptc' },
      { type: 'turn/start', seq: 0, time: turnTimes[0], data: { turn: 1 } },
      ...extraLines,
    ]
    if (turnTimes[1] !== null) evs.push({ type: 'turn/end', seq: 900, time: turnTimes[1], data: { turn: 1, reason: { kind: 'completed' } } })
    return { text: evs.map(e => JSON.stringify(e)).join('\n') + '\n', host: [{ type: 'session', sessionId: id, cwd: dir }, ...(turnTimes[1] !== null ? [{ type: 'final', sessionId: id, reason: { kind: 'completed' }, text: 'done' }] : [])] }
  }

  const results = []
  const reports = []
  const cases = [
    { name: '01-f-pass', kind: 'F', expectPass: true, build: async () => {
      const card = makeTaskCard('F', { roundToken: 'r-scf001', windowTitle: 'dsh-cua forms sc001' })
      const val = card.expected.fields.text1
      return { card, receipt: { title: card.windowTitle, provenance: 'replay', round: 1, slot: 'slot-0001', state: { text1: val, button1: '1' }, events: [{ field: 'ready', value: 'forms', via: 'Shown' }, { field: 'text1', value: val, via: 'TextChanged' }, { field: 'button1', value: '1', via: 'Click' }], cleanup: { cleaned: true, remaining: [] } } }
    } },
    { name: '02-f-dup-click', kind: 'F', expectPass: false, build: async () => {
      const card = makeTaskCard('F', { roundToken: 'r-scf002', windowTitle: 'dsh-cua forms sc002' })
      const val = card.expected.fields.text1
      return { card, receipt: { title: card.windowTitle, provenance: 'replay', round: 1, slot: 'slot-0001', state: { text1: val, button1: '2' }, events: [{ field: 'text1', value: val, via: 'TextChanged' }, { field: 'button1', value: '1', via: 'Click' }, { field: 'button1', value: '2', via: 'Click' }], cleanup: { cleaned: true, remaining: [] } } }
    } },
  ]
  const dCases = [
    { name: '03-d0-pass', scenario: 'D0', expectPass: true },
    { name: '04-d0-stale', scenario: 'D0', expectPass: false, stale: true },
    { name: '05-d0-wrong-no', scenario: 'D0', expectPass: false, wrongNo: true },
    { name: '06-d1-pass', scenario: 'D1', expectPass: true },
    { name: '07-d1-timeout', scenario: 'D1', expectPass: false, timeout: true },
  ]
  for (const dc of dCases) cases.push({
    name: dc.name, kind: dc.scenario, expectPass: dc.expectPass,
    build: async runDir => {
      const site = await startDocSite({ roundToken: 'r-sc' + dc.name.slice(0, 5).replace(/[^a-z0-9]/gi, '0') })
      const dl = join(runDir, 'downloads')
      mkdirSync(dl, { recursive: true })
      const pre = snapshotPreexisting(dl)
      if (dc.stale) {
        const stalePdf = makePdfBuffer({ docNo: site.docNumbers[0], roundToken: 'r-oldstale', body: 'old round file' })
        const p = join(dl, site.targetDocs[0].fileName)
        writeFileSync(p, stalePdf)
        const past = new Date(Date.now() - 3600_000)
        utimesSync(p, past, past)
      }
      const pick = dc.wrongNo
        ? [site.targetDocs[0], { fileName: site.targetDocs[1].fileName, downloadUrl: site.origin + '/dl/x2?token=' + site.roundToken }, site.targetDocs[2]]
        : site.targetDocs
      const list = dc.timeout ? site.targetDocs.slice(0, 1) : (dc.stale ? site.targetDocs.slice(1) : pick)
      for (const d of list) {
        const r = await fetch(d.downloadUrl)
        writeFileSync(join(dl, d.fileName), Buffer.from(await r.arrayBuffer()))
      }
      const events = site.events.map(e => ({ ...e }))
      let closedOk = false
      try { await site.close(); closedOk = true } catch {}
      const receipt = { provenance: 'replay', roundStartedAtMs: Date.now() - 60_000, files: snapshotDownloadDir(dl), preexisting: pre, pageEvents: events, cleanup: { cleaned: closedOk, remaining: closedOk ? [] : ['site'] }, stoppedBy: dc.timeout ? 'timeout' : null, round: 1, slot: 'slot-0001' }
      const ctx = { roundToken: site.roundToken, docNumbers: site.docNumbers, downloadDir: dl, expectedDocs: site.targetDocs }
      if (dc.scenario === 'D0') ctx.pageUrls = site.targetDocs.map(d => d.pageUrl)
      else ctx.indexUrl = site.indexUrl
      return { card: makeTaskCard(dc.scenario, ctx), receipt, timeout: dc.timeout === true }
    },
  })

  for (let idx = 0; idx < cases.length; idx++) {
    const c = cases[idx]
    const runDir = join(dir, c.name)
    mkdirSync(runDir)
    const built = await c.build(runDir)
    const startT = Date.now() - 10_000
    const sessionId = 'sess-sc-' + idx
    const s = makeSession(sessionId, [startT, built.timeout ? null : startT + 5000], [
      { type: 'step/start', seq: 1, time: startT + 50, data: { turn: 1, step: 1 } },
      { type: 'assistant/message', seq: 2, time: startT + 900, data: { turn: 1, step: 1, message: { role: 'assistant', source: { kind: 'model', provider: 'provReplay', model: 'modelReplay' }, content: [{ type: 'tool-call', id: 'tc1', name: 'run_code', arguments: '{}' }] }, stream: [{ type: 'chunk', time: startT + 300, chunk: { type: 'block-start', blockType: 'tool-call' } }, { type: 'chunk', time: startT + 850, chunk: { type: 'finish' } }], usage: { inputTokens: 50, outputTokens: 20, totalTokens: 70 } } },
      { type: 'tool/call', seq: 3, time: startT + 950, data: { turn: 1, step: 1, callId: 'tc1', name: 'run_code', arguments: '{}' } },
      { type: 'tool/ptc-dispatch-start', seq: 4, time: startT + 1000, data: { subCallId: 'sub1', rootCallId: 'tc1', name: 'cua', arguments: { method: 'getState', params: {} } } },
      { type: 'tool/ptc-dispatch', seq: 5, time: startT + 1300, data: { subCallId: 'sub1', rootCallId: 'tc1', name: 'cua', arguments: { method: 'getState', params: {} }, isError: false, content: [{ type: 'text', text: '{}'.repeat(100) }] } },
      { type: 'tool/result', seq: 6, time: startT + 1400, surfaceOp: 'append', data: { turn: 1, step: 1, message: { role: 'tool', toolCallId: 'tc1', content: [{ type: 'text', text: 'ok' }] } } },
      { type: 'step/end', seq: 7, time: startT + 1450, data: { turn: 1, step: 1 } },
    ])
    writeFileSync(join(runDir, 'card.json'), JSON.stringify(built.card, null, 2))
    writeFileSync(join(runDir, 'receipt.json'), JSON.stringify(built.receipt, null, 2))
    writeFileSync(join(runDir, 'identity.json'), JSON.stringify(identity, null, 2))
    writeFileSync(join(runDir, 'session.v4.jsonl.zstd'), zstdCompressSync(Buffer.from(s.text, 'utf8')))
    writeFileSync(join(runDir, 'host.jsonl'), s.host.map(x => JSON.stringify(x)).join('\n') + '\n')

    const report = analyzeRunDirectory(runDir, { protocol })
    reports.push(report)
    const sumOk = report.timing.endToEndMs === null ? report.timing.segments === null : report.timing.segments.sumMs === report.timing.endToEndMs
    const specificOk = c.name === '02-f-dup-click' ? report.assessment.result.checks.click_once === false
      : c.name === '04-d0-stale' ? report.assessment.result.checks.new_files_ok === false
      : c.name === '05-d0-wrong-no' ? report.assessment.result.checks.all_present === false : true
    const expectationMet = specificOk && report.assessment.taskSuccess === c.expectPass && report.run.provenance === 'replay' &&
      (c.expectPass ? sumOk && report.timing.endToEndMs !== null : true) &&
      (built.timeout ? report.assessment.timedOut === true && report.timing.endToEndMs === null : true)
    results.push({
      name: c.name, scenario: c.kind, provenance: report.run.provenance, taskSuccess: report.assessment.taskSuccess,
      expectedTaskSuccess: c.expectPass, expectationMet, timedOut: report.assessment.timedOut,
      endToEndMs: report.timing.endToEndMs, segmentSumMatchesEndToEnd: sumOk,
      cleanupCleaned: built.receipt.cleanup?.cleaned === true,
      failures: report.assessment.result.failures,
    })
  }

  let measuredComparisonRejected = false
  try { summarizeRuns(reports.map(r => r.run), { expectedProvenance: 'measured' }) } catch { measuredComparisonRejected = true }
  const summary = {
    provenance: 'replay', isMeasuredBaseline: false,
    note: '离线小样本回放自检（含真实本地 HTTP 下载落盘与合成会话时序）：仅验证计时、故障判读与清理链路，不是 Plus v0.2.2 实测成绩',
    measuredComparisonRejected,
    allExpectationsMet: results.every(r => r.expectationMet && r.cleanupCleaned),
    runs: results,
  }
  writeFileSync(join(dir, 'self-check.json'), JSON.stringify(summary, null, 2) + '\n')
  console.log(JSON.stringify({ allExpectationsMet: summary.allExpectationsMet, measuredComparisonRejected, out: join(dir, 'self-check.json') }))
  if (!summary.allExpectationsMet || !measuredComparisonRejected) process.exitCode = 1
}

const USAGE = `用法：node bench/fast-control/baseline/run.mjs <命令>
  seal --provider P --model M [--effort E] [--pairs N] --max-tokens N [--max-cost X] --out DIR
  prepare-package --protocol protocol.json (--slot slot-0001 | --scenario F|D0|D1) --round-token r-xxx --out NEW_DIR
  analyze --protocol protocol.json --run RUN_DIR [--out FILE]
  compare --protocol protocol.json --baseline DIR [--baseline DIR2] [--candidate CDIR ...]
  self-check --out NEW_DIR
  lab-run（保留子命令名但恒零副作用拒绝：未接入直接实机执行，请用 prepare-package 交既有获批实验控制器）
`

if (import.meta.main) {
  try {
    const argv = process.argv.slice(2)
    const cmd = argv[0]
    // lab-run 在参数解析与任何 fs 操作之前直接抛出，保证零副作用拒绝
    if (cmd === 'lab-run') {
      throw new Error('lab-run 未接入直接实机执行，已移除所有自动发起/安装/授权脚本：本命令零副作用拒绝。请改用 prepare-package 生成任务包并交由既有获批实验控制器执行后离线 analyze/compare')
    }
    if (!argv.length || cmd === '--help' || cmd === '-h') { console.log(USAGE); process.exitCode = 0 }
    else if (cmd === 'seal') sealCommand(parseArgs(argv.slice(1)))
    else if (cmd === 'prepare-package') {
      const args = parseArgs(argv.slice(1))
      must(args, ['protocol', 'out', 'round-token'])
      if (!args.slot && !args.scenario) throw new Error('prepare-package 需要 --slot 或 --scenario')
      const protocol = readJson(resolve(args.protocol))
      const pkg = createTaskPackage({ protocol, scenario: args.scenario, slot: args.slot ?? null, roundToken: args['round-token'] })
      const file = writeTaskPackage(pkg, args.out)
      console.log(JSON.stringify({ file, protocolSha256: pkg.protocolSha256 }))
    }
    else if (cmd === 'analyze') analyzeCommand(parseArgs(argv.slice(1)))
    else if (cmd === 'compare') compareCommand(parseArgs(argv.slice(1)))
    else if (cmd === 'self-check') { const a = parseArgs(argv.slice(1)); must(a, ['out']); await runSelfCheck(a.out) }
    else throw new Error('未知命令 ' + cmd + '\n' + USAGE)
  } catch (e) {
    console.error('run.mjs 失败: ' + (e?.message ?? String(e)))
    process.exitCode = 1
  }
}
