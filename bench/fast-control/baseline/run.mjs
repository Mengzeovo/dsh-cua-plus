#!/usr/bin/env node
// 01 基线离线判读、预登记封存、任务包契约生成入口。
// 安全边界：本文件不启动任何子进程、不安装插件、不驱动桌面、不处理应用授权，也不读任何个人会话目录。
// 实机执行须由既有获批实验控制器消费 task-package.json 并交回契约要求的原始回执后，离线 analyze / compare 复算。
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { BASELINE_ENV, createProtocol, sealProtocol, verifyProtocol } from './protocol.mjs'
import { summarizeRuns, compareScenarios } from './compare.mjs'
import { runSelfCheck } from './self-check.mjs'

const readJson = p => JSON.parse(readFileSync(p, 'utf8'))

export { analyzeRunDirectory } from './analyze.mjs'
import { analyzeRunDirectory } from './analyze.mjs'

/**
 * 生成无副作用、纯数据的实验任务包（内存对象）：交给既有获批实验控制器执行。
 * 包内不含任何可执行脚本、profile 安装步骤、自动授权逻辑或宿主命令行。
 */
export function createTaskPackage({ protocol, scenario, slot = null, roundToken = null, round = 1, side = 'baseline' } = {}) {
  verifyProtocol(protocol)
  let found
  if (slot !== null && slot !== undefined) {
    found = protocol.slots.find(s => s.slot === slot)
    if (!found) throw new Error('协议中不存在预登记 slot: ' + slot)
  } else {
    const matches = protocol.slots.filter(s => s.scenario === scenario && s.round === round && s.side === side)
    if (matches.length !== 1) throw new Error('须给出唯一预登记 slot（当前条件匹配 ' + matches.length + ' 个）')
    found = matches[0]
  }
  scenario = found.scenario
  round = found.round
  side = found.side
  if (typeof found.roundToken !== 'string' || !found.roundToken) throw new Error('协议 slot 未封存共享 roundToken，拒绝生成未绑定任务包')
  if (roundToken !== null && roundToken !== undefined && roundToken !== found.roundToken) {
    throw new Error('roundToken 与预登记 slot 封存共享 roundToken 不符：' + roundToken)
  }
  const effectiveRoundToken = found.roundToken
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
    scenario, round, side, slot: found.slot, pairKey: found.pairKey, positionInPair: found.positionInPair,
    roundToken: effectiveRoundToken, taskSeed: found.taskSeed ?? null,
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
      cardArguments: {
        kind: scenario, roundToken: effectiveRoundToken, timeoutMs: protocol.timeouts.taskMs,
        ...(scenario === 'F' ? { windowTitle: 'D3-F-' + effectiveRoundToken } : {}),
      },
      dynamicBindings: scenario === 'F'
        ? { windowTitle: 'D3-F-' + effectiveRoundToken, value: 'v030-' + effectiveRoundToken }
        : { roundToken: effectiveRoundToken, docNumberTemplate: 'DOC-' + effectiveRoundToken + '-0{1,2,3}', rule: '控制器用同一 roundToken 启动本轮 startDocSite 并把 targetDocs 原样传 makeTaskCard' },
      requiredInputs,
      goalRule: '向同 pairKey 两侧提供同一封存 roundToken 与同等完整目标；提示词由任务卡生成后原样提交，不拼接额外诱导',
    },
    fixturePlan: scenario === 'F'
      ? { target: '独立 WinForms Fixture.cs 窗口（可用 fixtures.mjs startWinFormsTarget）', expectedSource: '靶子 stdout 的 TextChanged / Click 事件与终值 state' }
      : { target: '本轮本地 loopback 测试站 + 本轮独立浏览器窗口 + 本轮临时下载目录', expectedSource: '下载目录真实文件字节与站点请求日志', faultInjectionNote: '负例故障样本只在任务卡/预登记中声明，不混进正常样本分母' },
    receiptContract: {
      requiredFiles: [
        'card.json（本轮 makeTaskCard 生成的原始任务卡，含 cardSha256）',
        'receipt.json（控制器/靶子回执，provenance 为 measured 时须满足全部预登记绑定字段）',
        'identity.json（版本、Plus 提交、唯一提供方路径与 systemInput/sessionLocked 实测回执、实际观察的模型与档位）',
        'session.v4.jsonl.zstd 或 session.v4.jsonl（本轮隔离 DSH_HOME 下真实持久会话日志）',
        'host.jsonl（必需：与持久会话日志交叉核对 sessionId 与结束 reason）',
      ],
      optionalFiles: [],
      prohibitedInputs: ['analysis.json（离线派生产物；analyze/compare 一律忽略，每次从原始文件重新复算）', '任何本机个人/历史会话日志'],
      receiptFields: {
        provenance: '固定 measured；离线回放只能用 replay 且不能进 measured 汇总',
        protocolSha256: '控制器执行时记录的真实封存协议摘要；analyze 只读该值并核对 protocol.seal，绝不代填',
        slot: '必须等于 protocol.slots 中对应 (scenario, round, side) 的 slot',
        pairKey: '必须与封存 slot.pairKey 一致',
        positionInPair: '必须与封存 slot.positionInPair 一致（1 或 2）',
        cardSha256: '必须等于本轮实际提交 card.json 的 cardSha256',
        round: '正整数轮次，必须等于 slot.round（缺失判 evidence_insufficient，不兜底 1）',
        roundStartedAtMs: '本轮开始有限墙钟毫秒（缺则证据不足）',
        sessionId: 'measured 必填：本轮持久会话日志 session id，必须与 extractTiming.sessionId（且与 host.jsonl sessionId 一致）完全相同',
        stoppedBy: 'null | timeout | cancelled | 其他停止原因字符串',
        F: 'title、state、events（Fixture.cs 原始 stdout 解析结果，须证明先填后点一次且点后无覆盖）',
        D: 'preexisting、files（[{ name, mtimeMs, data: <base64> }]）、pageEvents（站点请求日志，每项 at 必须为有限毫秒）',
        telemetry: '可选 { dedicatedRequests: 非负整数, actualCostAmount: 可选非负费用, source: 遥测来源 }；专用关闭经核实才填 0，未知省略',
      },
      identityFields: 'side（须等于 slot.side）、plusCommit、dshVersion、plusVersion、provider{entryId,uniqueServer,helperPath,expectedHelperPath,systemInput,sessionLocked,windowsProviderCount}、model{provider,model,reasoningEffort}',
      cleanupRule: 'cleanup.cleaned 必须 true 且 cleanup.remaining 必须显式空数组 []',
    },
    openGaps: [
      '本任务包尚未绑定任何具体实验控制器（未接入执行通道）；需负责人指定既有获批控制器及其预检/预算执行方式',
      '控制器的 Plus v0.2.2 隔离构建与真实模型预算仍需单独授权与实测核对',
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
    taskSeed: args['task-seed'] ?? 'v030-shared-task-seed-v1',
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

const USAGE = `用法：node bench/fast-control/baseline/run.mjs <命令>
  seal --provider P --model M [--effort E] [--pairs N] --max-tokens N [--max-cost X] --out DIR
  prepare-package --protocol protocol.json (--slot slot-0001 | --scenario F|D0|D1) [--round-token 须等于 slot 封存值] --out NEW_DIR
  analyze --protocol protocol.json --run RUN_DIR [--out FILE]
  compare --protocol protocol.json --baseline DIR [--baseline DIR2] [--candidate CDIR ...]
  self-check --out NEW_DIR
  lab-run（保留子命令名但恒零副作用拒绝：未接入直接实机执行，请用 prepare-package 交既有获批实验控制器）
`

const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(resolve(process.argv[1])).href
if (isMain) {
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
      must(args, ['protocol', 'out'])
      if (!args.slot && !args.scenario) throw new Error('prepare-package 需要 --slot 或 --scenario')
      const protocol = readJson(resolve(args.protocol))
      const pkg = createTaskPackage({ protocol, scenario: args.scenario, slot: args.slot ?? null, roundToken: args['round-token'] ?? null })
      const file = writeTaskPackage(pkg, args.out)
      console.log(JSON.stringify({ file, protocolSha256: pkg.protocolSha256 }))
    }
    else if (cmd === 'analyze') analyzeCommand(parseArgs(argv.slice(1)))
    else if (cmd === 'compare') compareCommand(parseArgs(argv.slice(1)))
    else if (cmd === 'self-check') { const a = parseArgs(argv.slice(1)); must(a, ['out']); const s = await runSelfCheck(a.out); console.log(JSON.stringify({ allExpectationsMet: s.allExpectationsMet, measuredComparisonRejected: s.measuredComparisonRejected, out: s.outFile })); if (!s.allExpectationsMet || !s.measuredComparisonRejected) process.exitCode = 1 }
    else throw new Error('未知命令 ' + cmd + '\n' + USAGE)
  } catch (e) {
    console.error('run.mjs 失败: ' + (e?.message ?? String(e)))
    process.exitCode = 1
  }
}
