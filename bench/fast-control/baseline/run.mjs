#!/usr/bin/env node
// 01 基线复跑与离线判读入口。
// 子命令：seal（预登记封存）、analyze（离线逐轮分段+独立判读）、compare（汇总/同期对照）、lab-run（实验室真实宿主入口，默认多重门禁锁死）。
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, utimesSync } from 'node:fs'
import { zstdCompressSync } from 'node:zlib'
import { makePdfBuffer } from './pdf.mjs'
import { join, resolve, basename } from 'node:path'
import { spawnSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { makeTaskCard, SCENARIOS } from './tasks.mjs'
import { BASELINE_ENV, createProtocol, sealProtocol, verifyProtocol } from './protocol.mjs'
import { judgeForm, judgeDownloads, assessEvidence } from './judge.mjs'
import { extractTiming } from './extract.mjs'
import { summarizeRuns, compareScenarios } from './compare.mjs'
import { startDocSite, snapshotDownloadDir, snapshotPreexisting, startWinFormsTarget } from './fixtures.mjs'

const readJson = p => JSON.parse(readFileSync(p, 'utf8'))
const shaFile = p => createHash('sha256').update(readFileSync(p)).digest('hex')

function findSessionLog(runDir, receipt = {}) {
  for (const name of ['session.v4.jsonl.zstd', 'session.v4.jsonl', 'session.jsonl', 'session.json']) {
    const p = join(runDir, name)
    if (existsSync(p)) return readFileSync(p)
  }
  if (typeof receipt.sessionLogPath === 'string' && existsSync(receipt.sessionLogPath)) return readFileSync(receipt.sessionLogPath)
  return null
}

function findHeadlessJson(runDir) {
  for (const name of ['host.jsonl', 'headless.jsonl']) {
    const p = join(runDir, name)
    if (existsSync(p)) return readFileSync(p, 'utf8')
  }
  return null
}

/** 离线分析一个 run 目录：不联网、不动桌面，返回完整报告对象（不自动写盘，由调用方或 CLI 决定落盘位置）。 */
export function analyzeRunDirectory(runDir, { protocol } = {}) {
  assert.ok(protocol, 'analyzeRunDirectory 需要已封存 protocol')
  verifyProtocol(protocol)
  const card = readJson(join(runDir, 'card.json'))
  const receipt = readJson(join(runDir, 'receipt.json'))
  const identity = readJson(join(runDir, 'identity.json'))
  const sessionLog = findSessionLog(runDir, receipt)
  const headlessJson = findHeadlessJson(runDir)
  if (sessionLog === null && headlessJson === null) throw new Error('runDir 缺少会话日志与 host.jsonl: ' + runDir)
  const timing = extractTiming(
    sessionLog !== null ? { sessionLog, ...(headlessJson !== null ? { headlessJson } : {}), roundStartedAtMs: receipt.roundStartedAtMs, roundEndedAtMs: receipt.roundEndedAtMs, timedOut: receipt.stoppedBy === 'timeout' }
      : { headlessJson, roundStartedAtMs: receipt.roundStartedAtMs, roundEndedAtMs: receipt.roundEndedAtMs },
  )
  // 会话日志模型与 identity.model 交叉核对（若会话内无 assistant/message 则用 identity.model）
  const assessment = assessEvidence({
    card, receipt, identity, protocol, timing,
    sessionEvidence: { present: sessionLog !== null },
  })
  const run = {
    scenario: card.kind,
    side: identity.side ?? 'baseline',
    round: receipt.round ?? 1,
    slot: receipt.slot ?? null,
    runDir: resolve(runDir),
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
  }
  return { schemaVersion: 1, cardKind: card.kind, card, assessment, timing, run }
}

function parseArgs(argv) {
  const flags = new Set(['force', 'i-accept-lab-run', 'approved-budget'])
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
  console.log(`analysis.json 已写入：${outFile}\n场景=${report.cardKind} provenance=${a.provenance} 独立结果通过=${a.result.pass} 证据完整=${a.evidenceComplete} taskSuccess=${a.taskSuccess} validity=${a.validity} endToEndMs=${report.timing.endToEndMs} 主模型请求尝试=${report.timing.models.main.totalAttempts} CUA读/写=${report.timing.cua.statusReads}/${report.timing.cua.actions}`)
  if (a.provenance !== 'measured') console.log('提示：本报告为回放/非实测来源，不计入实测基线。')
}

function loadRunRecord(dir, protocol) {
  const af = join(resolve(dir), 'analysis.json')
  const report = existsSync(af) ? readJson(af) : analyzeRunDirectory(resolve(dir), { protocol })
  return report.run ?? report
}

function compareCommand(args) {
  must(args, ['protocol'])
  const protocol = readJson(resolve(args.protocol))
  verifyProtocol(protocol)
  const prov = args.provenance ?? 'measured'
  const bDirs = args.baseline.flatMap(x => x.split(','))
  const cDirs = args.candidate.flatMap(x => x.split(','))
  if (!bDirs.length) throw new Error('compare 至少需要 --baseline <dir>')
  const bRuns = bDirs.map(d => loadRunRecord(d, protocol))
  if (prov !== 'measured') {
    if (cDirs.length) throw new Error('回放样本不能进行 measured 同期对照（provenance=' + prov + '）')
    const summary = summarizeRuns(bRuns, { expectedProvenance: prov })
    console.log(JSON.stringify({ provenance: prov, note: '回放样本汇总，不是实测基线', scenarios: summary }, null, 2))
    return
  }
  if (cDirs.length) {
    const cRuns = cDirs.map(d => loadRunRecord(d, protocol))
    console.log(JSON.stringify(compareScenarios(bRuns, cRuns, { protocol }), null, 2))
  } else {
    const summary = summarizeRuns(bRuns, { expectedProvenance: 'measured' })
    console.log(JSON.stringify({ provenance: 'measured', protocolSha256: protocol.seal.sha256, scenarios: summary, note: '单侧基线汇总；09 同期对照须重跑两侧并使用 compareScenarios' }, null, 2))
  }
}

// —— 以下为实验室真实宿主执行器（本任务未在实机/VM 执行；门禁先于一切文件写入与子进程） ——

const CUA_BUNDLE_PATCH = [
  '- insert:',
  '    - id: ui-cua',
  "      name: '@deepseek-ai/dsh-cua'",
  "      disabled: !!js process.platform !== 'win32'",
  '      config:',
  '        enabled: true',
  '    - id: cua-runtime',
  "      name: '@deepseek-ai/dsh-cua/runtime-group'",
  '      group: true',
  '      config:',
  '        - id: cua-provider-registry',
  "          name: '@deepseek-ai/dsh-computer-use'",
  '          inject: [cuaEnabled]',
  "        - id: cua-windows",
  "          name: '@deepseek-ai/dsh-cua-windows'",
  '          inject: [cuaEnabled]',
  "          disabled: true",
  '          config:',
  '            agentPreset: ptc',
].join('\n') + '\n'

// 隔离实验专用授权应答器：走宿主正常 userQuestions 流程，只对白名单应用选 Allow for this session，其余交回原处理器。
const LAB_CONSENT_JS = `export default {
  name: 'fast-control-lab-consent',
  inject: ['userQuestions'],
  apply(ctx, config) {
    const uq = ctx.userQuestions
    const orig = uq.ask.bind(uq)
    const fs = process.getBuiltinModule('node:fs')
    const rows = []
    const save = () => fs.writeFileSync(config.outFile, JSON.stringify(rows, null, 2))
    uq.ask = async (req) => {
      const qs = req?.questions ?? []
      if (qs.length === 1 && qs[0].id === 'cua-app-access') {
        const q = qs[0]
        const text = JSON.stringify(q.intent?.subject ?? {}) + ' ' + (q.question ?? '')
        const allowed = (config.allowNames ?? []).some(n => n && text.includes(n))
        const label = allowed ? 'Allow for this session' : 'Deny'
        rows.push({ at: Date.now(), subject: q.intent?.subject?.name ?? null, allowed, label })
        save()
        return { answers: [{ id: 'cua-app-access', selected: [label] }] }
      }
      return orig(req)
    }
    return () => { uq.ask = orig }
  },
}
`

function verifyPlusPayload(plusDir) {
  const dir = resolve(plusDir)
  const pkg = readJson(join(dir, 'package.json'))
  if (pkg.name !== 'dsh-cua-plus' || pkg.version !== BASELINE_ENV.plusVersion) throw new Error('plus-dir 不是 Plus v0.2.2 包: ' + dir)
  const manifest = readJson(join(dir, 'build-manifest.json'))
  if (manifest.backendRevision !== BASELINE_ENV.plusCommit) throw new Error('plus-dir build-manifest.json backendRevision 不是 e417c971...: ' + manifest.backendRevision)
  for (const [rel, digest] of Object.entries(manifest.files ?? {})) {
    const p = join(dir, rel)
    if (!existsSync(p) || shaFile(p) !== digest) throw new Error('Plus 载荷哈希不符: ' + rel)
  }
  const exe = join(dir, 'native/bin/win-x64/dsh-cua-windows.exe')
  if (!existsSync(exe)) throw new Error('plus-dir 缺少 Windows 原生辅助程序')
  return { dir, manifest, exe, patch: join(dir, 'cordis.patch.yml') }
}

async function labRun(args) {
  // 三道纯内存/环境门禁：绝不创建目录、绝不启动子进程
  if (!args['i-accept-lab-run']) throw new Error('lab-run 门禁未过：需显式 --i-accept-lab-run 并在获批独占实验环境运行')
  if (process.env.COMPUTERNAME !== 'DSH-CUA-WIN11') throw new Error('lab-run 门禁未过：仅允许专用测试机 DSH-CUA-WIN11，当前 COMPUTERNAME=' + process.env.COMPUTERNAME)
  if (process.env.DSH_CUA_ALLOW_INPUT || process.env.DSH_CUA_ALLOW_LOCKED) throw new Error('lab-run 门禁未过：禁止设置 DSH_CUA_ALLOW_INPUT 或 DSH_CUA_ALLOW_LOCKED')

  must(args, ['protocol', 'scenario', 'work-root', 'install-root', 'plus-dir'])
  if (!SCENARIOS.includes(args.scenario)) throw new Error('未知 --scenario: ' + args.scenario)
  const protocol = readJson(resolve(args.protocol))
  verifyProtocol(protocol)
  const workRoot = resolve(args['work-root'])
  if (existsSync(workRoot)) throw new Error('work-root 已存在，拒绝复用或覆盖: ' + workRoot)
  const plus = verifyPlusPayload(args['plus-dir'])
  const installRoot = resolve(args['install-root'])
  const dshExe = join(installRoot, 'DeepSeek Harness.exe')
  const binJs = join(installRoot, 'resources/app.asar/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js')
  if (!existsSync(dshExe) || !existsSync(binJs)) throw new Error('install-root 缺少 DSH 可执行文件或 CLI bin.js')

  const runRoot = join(workRoot, 'evidence')
  const home = join(workRoot, 'home')
  const tmp = join(workRoot, 'tmp')
  mkdirSync(runRoot, { recursive: true })
  mkdirSync(home, { recursive: true })
  mkdirSync(tmp, { recursive: true })

  // 隔离靶子
  const token = 'r-' + createHash('sha256').update(workRoot + Date.now()).digest('hex').slice(0, 8)
  let fixture = null, site = null, downloadDir = null, preexisting = [], card, grants = []
  let stoppedBy = null, hostExit = null, sessionCopied = null
  const startedAt = Date.now()
  try {
    if (args.scenario === 'F') {
      fixture = await startWinFormsTarget({ mode: 'forms' })
      card = makeTaskCard('F', { roundToken: token, windowTitle: fixture.title, timeoutMs: protocol.timeouts.taskMs })
    } else {
      downloadDir = join(workRoot, 'downloads')
      mkdirSync(downloadDir)
      preexisting = snapshotPreexisting(downloadDir)
      site = await startDocSite({ roundToken: token, faultMode: args['fault-mode'] ?? null, slowMs: protocol.timeouts.taskMs + 5000 })
      const ctx = { roundToken: token, docNumbers: site.docNumbers, downloadDir, expectedDocs: site.targetDocs, timeoutMs: protocol.timeouts.taskMs }
      if (args.scenario === 'D0') ctx.pageUrls = site.targetDocs.map(d => d.pageUrl)
      else ctx.indexUrl = site.indexUrl
      card = makeTaskCard(args.scenario, ctx)
    }
    writeFileSync(join(runRoot, 'card.json'), JSON.stringify(card, null, 2) + '\n')

    // 在隔离 DSH_HOME 下建实验 profile（本地 CUA bundle + 白名单授权 bundle + dsh-cua-plus）
    const profile = 'v030-base'
    const cuaBundleDir = join(workRoot, 'bundles/cua')
    const consentBundleDir = join(workRoot, 'bundles/consent')
    mkdirSync(cuaBundleDir, { recursive: true })
    mkdirSync(consentBundleDir, { recursive: true })
    writeFileSync(join(cuaBundleDir, 'package.json'), JSON.stringify({ name: 'v030-lab-cua', version: '1.0.0', dsh: { bundle: { patch: './cordis.patch.yml' } } }, null, 2))
    writeFileSync(join(cuaBundleDir, 'cordis.patch.yml'), CUA_BUNDLE_PATCH)
    writeFileSync(join(consentBundleDir, 'package.json'), JSON.stringify({ name: 'v030-lab-consent', version: '1.0.0', main: './index.js', dsh: { bundle: { patch: './cordis.patch.yml' } } }, null, 2))
    writeFileSync(join(consentBundleDir, 'index.js'), LAB_CONSENT_JS)
    const grantsFile = join(workRoot, 'grants.json')
    const allowNames = args.scenario === 'F' ? [fixture.title, 'dsh-cua-fixture'] : ['Edge', 'edge', 'msedge']
    writeFileSync(join(consentBundleDir, 'cordis.patch.yml'), [
      '- insert:',
      '    - id: v030-lab-consent',
      "      name: 'v030-lab-consent'",
      '      config:',
      `        outFile: ${JSON.stringify(grantsFile)}`,
      `        allowNames: ${JSON.stringify(allowNames)}`,
    ].join('\n') + '\n')

    const profileDir = join(home, 'profiles', profile)
    mkdirSync(profileDir, { recursive: true })
    writeFileSync(join(profileDir, 'package.json'), JSON.stringify({
      name: 'dsh-profile-' + profile, private: true,
      dependencies: {
        'dsh-cua-plus': 'link:' + plus.dir.replaceAll('\\', '/'),
        'v030-lab-cua': 'link:' + cuaBundleDir.replaceAll('\\', '/'),
        'v030-lab-consent': 'link:' + consentBundleDir.replaceAll('\\', '/'),
      },
      dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-headless', 'v030-lab-cua', 'v030-lab-consent', 'dsh-cua-plus'] } },
    }, null, 2))
    const modelPatch = { ...protocol.model }
    const modelLines = ['- id: agent-default-model', '  config:', '    provider: ' + JSON.stringify(modelPatch.provider), '    model: ' + JSON.stringify(modelPatch.model)]
    if (modelPatch.reasoningEffort) modelLines.push('    reasoningEffort: ' + JSON.stringify(modelPatch.reasoningEffort))
    writeFileSync(join(profileDir, 'cordis.patch.yml'), modelLines.join('\n') + '\n')

    const childEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1', DSH_HOME: home, DSH_CUA_HOME: home, TMP: tmp, TEMP: tmp }
    delete childEnv.DSH_CUA_PATCH
    // 离线 link 依赖到 profile（复用 DSH 自带 plugin add 机制）
    const inst = spawnSync(dshExe, ['--expose-internals', binJs, 'plugin', '--profile', profile, 'install', '--offline', '--prefer-offline'], {
      env: { ...childEnv, PNPM_CONFIG_OFFLINE: 'true', PNPM_CONFIG_IGNORE_SCRIPTS: 'true' }, encoding: 'utf8', timeout: 300_000, windowsHide: true,
    })
    writeFileSync(join(runRoot, 'profile-install.log'), (inst.stdout ?? '') + '\n' + (inst.stderr ?? '') + '\nexit=' + inst.status)
    if (inst.status !== 0) throw new Error('隔离 profile 离线安装失败，见 profile-install.log')
    const dump = spawnSync(dshExe, [binJs, '--profile', profile, '--dump-config'], { env: childEnv, encoding: 'utf8', timeout: 60_000, windowsHide: true })
    writeFileSync(join(runRoot, 'dump-config.yml'), dump.stdout ?? '')
    if (dump.status !== 0 || !String(dump.stdout).includes('cua-plus-windows')) throw new Error('--dump-config 未见 cua-plus-windows，停止运行')

    // 周期采样 dsh-cua-windows.exe 路径以核对唯一提供方辅助进程路径
    const samples = []
    const psSample = () => {
      const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        "Get-CimInstance Win32_Process -Filter \"Name='dsh-cua-windows.exe'\" | ForEach-Object { @{path=$_.ExecutablePath;pid=$_.ProcessId;cmd=$_.CommandLine} } | ConvertTo-Json -Compress"], { encoding: 'utf8', timeout: 15_000, windowsHide: true })
      try { const v = JSON.parse(r.stdout || '[]'); samples.push({ at: Date.now(), helpers: Array.isArray(v) ? v : [v] }) } catch { samples.push({ at: Date.now(), helpers: [] }) }
    }
    psSample()
    const timer = setInterval(psSample, 3000)
    timer.unref?.()

    let timedOut = false
    try {
      await new Promise(resolveRun => {
        const child = spawn(dshExe, [binJs, '--profile', profile, '--permission-mode', 'danger-full-access', '--approval-policy', 'ask', '--json', card.prompt], {
          cwd: workRoot, env: { ...childEnv, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
        })
        let out = '', err = ''
        child.stdout.setEncoding('utf8').on('data', d => { out += d })
        child.stderr.setEncoding('utf8').on('data', d => { err += d })
        const killTimer = setTimeout(() => { timedOut = true; stoppedBy = 'timeout'; child.kill('SIGKILL') }, protocol.timeouts.taskMs)
        child.on('exit', code => { clearTimeout(killTimer); hostExit = code; writeFileSync(join(runRoot, 'host.jsonl'), out); writeFileSync(join(runRoot, 'host.stderr.log'), err); resolveRun() })
      })
    } finally { clearInterval(timer) }
    if (timedOut) stoppedBy = 'timeout'
    else if (hostExit !== 0) stoppedBy = 'host-exit-' + hostExit

    // 按 --json sessionId 找本轮隔离 DSH_HOME 内的持久会话日志并复制到证据目录
    const hostText = readFileSync(join(runRoot, 'host.jsonl'), 'utf8')
    const sessionLine = hostText.split(/\r?\n/).map(l => { try { return JSON.parse(l) } catch { return null } }).find(o => o?.type === 'session')
    if (sessionLine?.sessionId) {
      const sessionsRoot = join(home, 'sessions')
      const stack = existsSync(sessionsRoot) ? [sessionsRoot] : []
      while (stack.length) {
        const cur = stack.pop()
        for (const name of readdirSync(cur)) {
          const p = join(cur, name)
          try {
            if (lstatSync(p).isDirectory()) stack.push(p)
            else if (name.startsWith('session.v4.jsonl') && p.includes(sessionLine.sessionId)) {
              const dest = join(runRoot, name)
              writeFileSync(dest, readFileSync(p))
              sessionCopied = dest
            }
          } catch {}
        }
      }
    }
  } catch (e) {
    stoppedBy = stoppedBy ?? 'runner-error'
    writeFileSync(join(runRoot, 'runner-error.txt'), String(e?.stack ?? e))
  } finally {
    const cleanup = { cleaned: true, remaining: [] }
    try { if (fixture) await fixture.close() } catch (e) { cleanup.cleaned = false; cleanup.error = String(e) }
    try { if (site) await site.close() } catch (e) { cleanup.cleaned = false; cleanup.error = String(e) }
    const endedAt = Date.now()
    const receipt = {
      provenance: 'measured', roundStartedAtMs: startedAt, roundEndedAtMs: endedAt, stoppedBy, hostExit,
      cleanup, sessionLogPath: sessionCopied,
      round: args.round ? Number(args.round) : 1, slot: args.slot ?? null,
    }
    if (fixture) Object.assign(receipt, fixture.snapshot())
    if (site) {
      Object.assign(receipt, { files: snapshotDownloadDir(downloadDir), preexisting, pageEvents: site.events })
    }
    if (existsSync(join(workRoot, 'grants.json'))) grants = readJson(join(workRoot, 'grants.json'))
    receipt.grants = grants
    writeFileSync(join(runRoot, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n')

    // provider 证据：来自真实进程采样、CLI --version 和会话内 getCapabilities 回执；未采到的项保持 null，不冒充 false/0
    let dshVersion = null
    const ver = spawnSync(dshExe, ['--expose-internals', binJs, '--version'], { env: { ...childEnv, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', timeout: 30_000, windowsHide: true })
    if (ver.status === 0) dshVersion = String(ver.stdout ?? '').trim()
    let caps = null
    try {
      const rawLog = sessionCopied ? readFileSync(sessionCopied) : null
      if (rawLog) {
        const lines = (await import('./extract.mjs')).decodeSessionText(rawLog).split(/\r?\n/).filter(Boolean).map(l => JSON.parse(l))
        for (const e of lines) {
          if (e.type === 'tool/ptc-dispatch' && e.data?.name === 'cua' && e.data?.arguments?.method === 'getCapabilities' && !caps) {
            const t = (e.data.content ?? []).find(c => c?.type === 'text')?.text
            try { caps = JSON.parse(t) } catch {}
          }
        }
      }
    } catch {}
    const paths = [...new Set(samples.flatMap(s => s.helpers.map(h => h.path).filter(Boolean)))]
    const expectedExe = plus.exe
    const provider = {
      entryId: paths.length && paths.every(p => p.toLowerCase() === expectedExe.toLowerCase()) ? 'cua-plus-windows' : null,
      uniqueServer: samples.some(s => s.helpers.filter(h => String(h.cmd ?? '').includes('--shared-server')).length === 1) ? true : (samples.length ? false : null),
      helperPath: paths.length === 1 ? paths[0] : null, expectedHelperPath: expectedExe,
      systemInput: caps && typeof caps.systemInput === 'boolean' ? caps.systemInput : null,
      sessionLocked: caps && typeof caps.sessionLocked === 'boolean' ? caps.sessionLocked : null,
      windowsProviderCount: paths.length ? paths.length : null,
      samples,
      note: 'systemInput/sessionLocked 取自会话 getCapabilities 回执（未调用 getCapabilities 则为 null 并判证据不足）',
    }
    const identity = {
      side: 'baseline', dshVersion, plusVersion: BASELINE_ENV.plusVersion, plusCommit: plus.manifest.backendRevision,
      provider, model: protocol.model, modelVerifiedAt: '由 analyze 结合会话 assistant/message.source 复核',
    }
    writeFileSync(join(runRoot, 'identity.json'), JSON.stringify(identity, null, 2) + '\n')
    console.log('Lab run 证据目录: ' + runRoot)
    try {
      const report = analyzeRunDirectory(runRoot, { protocol })
      writeFileSync(join(runRoot, 'analysis.json'), JSON.stringify(report, null, 2) + '\n')
      console.log(JSON.stringify(report.assessment, null, 2))
      if (!report.assessment.taskSuccess) process.exitCode = 2
    } catch (e) { console.error('离线分析未完成: ' + e.message); process.exitCode = 3 }
  }
}

async function runSelfCheck(outDir) {
  const dir = resolve(outDir)
  if (existsSync(dir)) throw new Error('self-check 输出目录已存在，请换一个空路径: ' + dir)
  mkdirSync(dir, { recursive: true })
  const protocol = sealProtocol(createProtocol({
    model: { provider: 'provReplay', model: 'modelReplay', reasoningEffort: 'low' },
    costCap: { maxTotalTokens: 500000 }, pairsPerScenario: 2,
  }))
  const T = 1_800_000_000_000
  const identity = {
    side: 'baseline', dshVersion: '0.3.0-rc.4', plusVersion: '0.2.2', plusCommit: 'e417c971cffff76ce776121b6bb4977cb0375591',
    provider: { entryId: 'cua-plus-windows', uniqueServer: true, helperPath: 'C:/replay/plus/h.exe', expectedHelperPath: 'C:/replay/plus/h.exe', systemInput: false, sessionLocked: false, windowsProviderCount: 1 },
    model: protocol.model,
  }

  const makeSession = (id, turnTimes, extraLines = []) => {
    const evs = [
      { type: 'session', version: 4, id, createdAt: T, cwd: dir, agentPreset: 'ptc' },
      { type: 'turn/start', seq: 0, time: turnTimes[0], data: { turn: 1 } },
      ...extraLines,
    ]
    if (turnTimes[1] !== null) evs.push({ type: 'turn/end', seq: 900, time: turnTimes[1], data: { turn: 1, reason: { kind: 'completed' } } })
    return { text: evs.map(e => JSON.stringify(e)).join('\n') + '\n', host: [{ type: 'session', sessionId: id, cwd: dir }, ...(turnTimes[1] !== null ? [{ type: 'final', sessionId: id, reason: { kind: 'completed' }, text: 'done' }] : [])] }
  }

  const results = []
  const reports = []
  const cases = [
    { name: '01-f-pass', kind: 'F', expectPass: true, build: async runDir => {
      const card = makeTaskCard('F', { roundToken: 'r-scf001', windowTitle: 'dsh-cua forms sc001' })
      const val = card.expected.fields.text1
      const receipt = { title: card.windowTitle, provenance: 'replay', round: 1, slot: 'slot-0001', state: { text1: val, button1: '1' }, events: [{ field: 'ready', value: 'forms', via: 'Shown' }, { field: 'text1', value: val, via: 'TextChanged' }, { field: 'button1', value: '1', via: 'Click' }], cleanup: { cleaned: true, remaining: [] } }
      return { card, receipt }
    } },
    { name: '02-f-dup-click', kind: 'F', expectPass: false, build: async () => {
      const card = makeTaskCard('F', { roundToken: 'r-scf002', windowTitle: 'dsh-cua forms sc002' })
      const val = card.expected.fields.text1
      const receipt = { title: card.windowTitle, provenance: 'replay', round: 1, slot: 'slot-0001', state: { text1: val, button1: '2' }, events: [{ field: 'text1', value: val, via: 'TextChanged' }, { field: 'button1', value: '1', via: 'Click' }, { field: 'button1', value: '2', via: 'Click' }], cleanup: { cleaned: true, remaining: [] } }
      return { card, receipt }
    } },
  ]
  // D 小样本使用真实 loopback HTTP 站点下载落盘再取真实快照（下载后关闭站点并验证端口关闭）
  const dCases = [
    { name: '03-d0-pass', scenario: 'D0', expectPass: true, mutate: null },
    { name: '04-d0-stale', scenario: 'D0', expectPass: false, stale: true },
    { name: '05-d0-wrong-no', scenario: 'D0', expectPass: false, wrongNo: true },
    { name: '06-d1-pass', scenario: 'D1', expectPass: true, indexOnly: true },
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
            const pick = dc.wrongNo ? [site.targetDocs[0], { fileName: site.targetDocs[1].fileName, downloadUrl: site.origin + '/dl/x2?token=' + site.roundToken }, site.targetDocs[2]] : site.targetDocs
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
    writeFileSync(join(runDir, 'analysis.json'), JSON.stringify(report, null, 2))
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
  analyze --protocol protocol.json --run RUN_DIR [--out FILE]
  compare --protocol protocol.json --baseline DIR [--baseline DIR2] [--candidate CDIR ...]
  self-check --out DIR
  lab-run --protocol protocol.json --scenario F|D0|D1 --work-root DIR --install-root DIR --plus-dir DIR --i-accept-lab-run
`

if (import.meta.main) {
  try {
    const argv = process.argv.slice(2)
    if (!argv.length || argv[0] === '--help' || argv[0] === '-h') { console.log(USAGE); process.exitCode = 0 }
    else if (argv[0] === 'seal') sealCommand(parseArgs(argv.slice(1)))
    else if (argv[0] === 'analyze') analyzeCommand(parseArgs(argv.slice(1)))
    else if (argv[0] === 'compare') compareCommand(parseArgs(argv.slice(1)))
    else if (argv[0] === 'self-check') { must(parseArgs(argv.slice(1)), ['out']); await runSelfCheck(parseArgs(argv.slice(1)).out) }
    else if (argv[0] === 'lab-run') await labRun(parseArgs(argv.slice(1)))
    else throw new Error('未知命令 ' + argv[0] + '\n' + USAGE)
  } catch (e) {
    console.error('run.mjs 失败: ' + (e?.message ?? String(e)))
    process.exitCode = 1
  }
}