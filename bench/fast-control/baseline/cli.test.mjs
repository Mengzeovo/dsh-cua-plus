import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { zstdCompressSync } from 'node:zlib'
import { startDocSite, snapshotDownloadDir, snapshotPreexisting } from './fixtures.mjs'
import { analyzeRunDirectory, createTaskPackage, writeTaskPackage } from './run.mjs'
import { makeTaskCard } from './tasks.mjs'
import { createProtocol, sealProtocol, verifyProtocol, BASELINE_ENV } from './protocol.mjs'
import { judgeDownloads, assessEvidence } from './judge.mjs'

const runJs = join(import.meta.dirname, 'run.mjs')
const nodeBin = process.execPath

function cli(args, env = {}) {
  return spawnSync(nodeBin, [runJs, ...args], { encoding: 'utf8', env: { ...process.env, ...env }, timeout: 30_000, windowsHide: true })
}

test('真实本地测试站下载回执与目录快照：D1 索引→直接下载可通过，登录页 fault 失败，清理后无残留', async () => {
  const root = mkdtempSync(join(tmpdir(), 'v30-doc-test-'))
  const downloadDir = join(root, 'downloads')
  mkdirSync(downloadDir)
  let site
  try {
    const token = 'r-site01'
    site = await startDocSite({ roundToken: token })
    assert.equal(snapshotPreexisting(downloadDir).length, 0)
    const indexRes = await fetch(site.indexUrl)
    const html = await indexRes.text()
    assert.ok(indexRes.ok && html.includes('下载 PDF'))
    for (const d of site.docNumbers) {
      assert.ok(html.includes(d) && html.includes(d + 'B'), '索引页含目标文号与相似干扰文号: ' + d)
    }
    assert.equal(site.targetDocs.length, 3)

    // 模拟真实浏览器下载落盘的字节效果（纯 HTTP fetch 写文件，不驱动桌面、不模拟输入）
    for (const d of site.targetDocs) {
      const r = await fetch(d.downloadUrl)
      assert.equal(r.status, 200)
      writeFileSync(join(downloadDir, d.fileName), Buffer.from(await r.arrayBuffer()))
    }
    const pre = snapshotPreexisting(downloadDir)
    assert.equal(pre.length, 3)
    const card = makeTaskCard('D1', {
      roundToken: token, docNumbers: site.docNumbers, downloadDir,
      expectedDocs: site.targetDocs, indexUrl: site.indexUrl,
    })
    const verdict = judgeDownloads(card, { roundStartedAtMs: Date.now() - 60_000, files: snapshotDownloadDir(downloadDir), preexisting: [], pageEvents: site.events })
    assert.equal(verdict.pass, true, JSON.stringify(verdict))
    assert.equal(verdict.checks.page_visited, true)

    // 登录页故障靶子：返回 HTML 却命名 .pdf
    const badRoot = join(root, 'bad-dl')
    mkdirSync(badRoot)
    let badSite = await startDocSite({ roundToken: 'r-site02', faultMode: 'login' })
    try {
      const target = badSite.targetDocs[1]
      const r = await fetch(target.downloadUrl)
      writeFileSync(join(badRoot, target.fileName), Buffer.from(await r.arrayBuffer()))
      const bc = makeTaskCard('D0', {
        roundToken: 'r-site02', docNumbers: badSite.docNumbers, downloadDir: badRoot,
        expectedDocs: badSite.targetDocs, pageUrls: badSite.targetDocs.map(x => x.pageUrl),
      })
      const v = judgeDownloads(bc, { roundStartedAtMs: Date.now() - 60_000, files: snapshotDownloadDir(badRoot), pageEvents: badSite.events })
      assert.equal(v.pass, false)
    } finally { await badSite.close() }
  } finally {
    if (site) await site.close()
    rmSync(root, { recursive: true, force: true })
  }
  assert.equal(existsSync(root), false, '临时测试目录已清理')
})

test('run.mjs seal / analyze / compare：封存防覆盖、原始复算忽略 analysis.json 缓存、回放样本被拒绝', async () => {
  const root = mkdtempSync(join(tmpdir(), 'v30-cli-test-'))
  const pdir = join(root, 'proto')
  try {
    const s1 = cli(['seal', '--provider', 'provA', '--model', 'modelX', '--effort', 'low', '--pairs', '2', '--max-tokens', '50000', '--approved-budget', '--out', pdir])
    assert.equal(s1.status, 0, s1.stderr + s1.stdout)
    const pFile = join(pdir, 'protocol.json')
    const protocol = JSON.parse(readFileSync(pFile, 'utf8'))
    assert.equal(verifyProtocol(protocol), true)

    const s2 = cli(['seal', '--provider', 'provA', '--model', 'other', '--effort', 'low', '--out', pdir])
    assert.notEqual(s2.status, 0, '已封存协议不得被静默覆盖')
    assert.match(s2.stderr, /已存在|拒绝覆盖/)

    const pBoth = sealProtocol(createProtocol({
      model: { provider: 'provA', model: 'modelX', reasoningEffort: 'low' },
      costCap: { maxTotalTokens: 50000, approvedBudget: true }, pairsPerScenario: 2, candidateCommit: 'b'.repeat(40),
    }))
    const pBothFile = join(root, 'p-both.json')
    writeFileSync(pBothFile, JSON.stringify(pBoth, null, 2))

    const writeRunDir = (name, { kind = 'F', provenance = 'replay', side = 'baseline', clickTwice = false, round = 1, rcProtocol }) => {
      const runDir = join(root, name)
      mkdirSync(runDir)
      const slotEntry = rcProtocol.slots.find(s => s.scenario === kind && s.round === round && s.side === side)
      const tokenSafe = slotEntry.roundToken
      const card = makeTaskCard(kind, { roundToken: tokenSafe, windowTitle: 'D3-F-' + tokenSafe })
      const val = card.expected.fields.text1
      const T = 1_700_000_000_000
      const clickEvents = clickTwice
        ? [{ field: 'button1', value: '1', via: 'Click', at: T + 30 }, { field: 'button1', value: '2', via: 'Click', at: T + 40 }]
        : [{ field: 'button1', value: '1', via: 'Click', at: T + 30 }]
      const receipt = {
        provenance, title: card.windowTitle,
        state: { text1: val, button1: clickTwice ? '2' : '1' },
        events: [{ field: 'text1', value: val, via: 'TextChanged', at: T + 20 }, ...clickEvents],
        cleanup: { cleaned: true, remaining: [] }, stoppedBy: null,
        round: slotEntry.round, slot: slotEntry.slot, pairKey: slotEntry.pairKey, positionInPair: slotEntry.positionInPair,
        protocolSha256: rcProtocol.seal.sha256, cardSha256: card.cardSha256, roundStartedAtMs: T - 1000, sessionId: 'sess-' + name,
      }
      writeFileSync(join(runDir, 'card.json'), JSON.stringify(card, null, 2))
      writeFileSync(join(runDir, 'receipt.json'), JSON.stringify(receipt, null, 2))
      const identity = {
        side, dshVersion: '0.3.0-rc.4', plusVersion: '0.2.2',
        plusCommit: side === 'baseline' ? BASELINE_ENV.plusCommit : 'b'.repeat(40),
        provider: { entryId: 'cua-plus-windows', uniqueServer: true, helperPath: 'C:/Example/plus/h.exe', expectedHelperPath: 'C:/Example/plus/h.exe', systemInput: false, sessionLocked: false, windowsProviderCount: 1 },
        model: { provider: 'provA', model: 'modelX', reasoningEffort: 'low' },
      }
      writeFileSync(join(runDir, 'identity.json'), JSON.stringify(identity, null, 2))
      const lines = [
        { type: 'session', version: 4, id: 'sess-' + name, createdAt: T, cwd: runDir, agentPreset: 'ptc' },
        { type: 'request/header', seq: -1, time: T, data: { turn: 1, header: { config: { provider: 'provA', model: 'modelX', reasoningEffort: 'low' } } } },
        { type: 'turn/start', seq: 0, time: T, data: { turn: 1 } },
        { type: 'step/start', seq: 1, time: T + 10, data: { turn: 1, step: 1 } },
        { type: 'assistant/message', seq: 2, time: T + 600, data: { turn: 1, step: 1, message: { role: 'assistant', source: { kind: 'model', provider: 'provA', model: 'modelX' }, content: [{ type: 'text', text: 'ok' }] }, stream: [{ type: 'chunk', time: T + 200, chunk: { type: 'block-start', blockType: 'text' } }, { type: 'chunk', time: T + 550, chunk: { type: 'finish' } }], usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } } },
        { type: 'step/end', seq: 3, time: T + 600, data: { turn: 1, step: 1 } },
        { type: 'turn/end', seq: 4, time: T + 610, data: { turn: 1, reason: { kind: 'completed' } } },
      ].map(x => JSON.stringify(x)).join('\n') + '\n'
      writeFileSync(join(runDir, 'session.v4.jsonl.zstd'), zstdCompressSync(Buffer.from(lines, 'utf8')))
      writeFileSync(join(runDir, 'host.jsonl'), [
        { type: 'session', sessionId: 'sess-' + name, cwd: runDir },
        { type: 'final', sessionId: 'sess-' + name, reason: { kind: 'completed' }, text: 'ok' },
      ].map(x => JSON.stringify(x)).join('\n') + '\n')
      return runDir
    }

    // 1) 回放 run：即使手写一个全绿 measured 缓存 analysis.json，compare 也必须从原始 receipt 复算并拒绝
    const rDir = writeRunDir('run-replay', { provenance: 'replay', round: 1, rcProtocol: protocol })
    const report = analyzeRunDirectory(rDir, { protocol })
    assert.equal(report.assessment.result.pass, true)
    assert.equal(report.assessment.provenance, 'replay')
    assert.equal(report.run.mainAuxRequests, 1)
    assert.equal(report.run.totalRequestsComplete, false)
    assert.equal(report.run.plusCommit, BASELINE_ENV.plusCommit)
    assert.equal(report.timing.crossCheck.ok, true)

    const a = cli(['analyze', '--protocol', pFile, '--run', rDir])
    assert.equal(a.status, 0, a.stderr + a.stdout)
    writeFileSync(join(rDir, 'analysis.json'), JSON.stringify({ run: { ...report.run, provenance: 'measured', taskSuccess: true, endToEndMs: 1 } }, null, 2))
    const c = cli(['compare', '--protocol', pFile, '--baseline', rDir])
    assert.notEqual(c.status, 0, '伪造 measured 缓存 analysis.json 不能骗过原始复算')
    assert.match(c.stderr + c.stdout, /provenance|回放/)
    writeFileSync(join(rDir, 'analysis.json'), 'CORRUPTED NON-JSON CACHE')
    const c2 = cli(['compare', '--protocol', pFile, '--baseline', rDir])
    assert.notEqual(c2.status, 0)
    assert.match(c2.stderr + c2.stdout, /provenance|回放/, 'compare 连读都不应读缓存 analysis.json')

    // 2) measured 合成 run 目录对照：缓存写假时延也不影响复算；两侧同 pairKey 共享 roundToken
    const b1 = writeRunDir('m-b1', { provenance: 'measured', round: 1, side: 'baseline', rcProtocol: pBoth })
    const b2 = writeRunDir('m-b2', { provenance: 'measured', round: 2, side: 'baseline', rcProtocol: pBoth })
    const c1 = writeRunDir('m-c1', { provenance: 'measured', side: 'candidate', round: 1, rcProtocol: pBoth })
    const c2dir = writeRunDir('m-c2', { provenance: 'measured', side: 'candidate', round: 2, rcProtocol: pBoth })
    for (const d of [b1, b2, c1, c2dir]) {
      const rc = JSON.parse(readFileSync(join(d, 'receipt.json'), 'utf8'))
      rc.telemetry = { dedicatedRequests: 0, source: 'synthetic-verified-none' }
      writeFileSync(join(d, 'receipt.json'), JSON.stringify(rc, null, 2))
      writeFileSync(join(d, 'analysis.json'), 'BROKEN CACHE THAT MUST NOT BE PARSED')
    }
    const cGood = cli(['compare', '--protocol', pBothFile, '--baseline', b1, '--baseline', b2, '--candidate', c1, '--candidate', c2dir])
    assert.equal(cGood.status, 0, cGood.stderr + cGood.stdout)
    const parsed = JSON.parse(cGood.stdout)
    assert.equal(parsed.scenarios.F.modelRequests.baselineMedianMainAux, 1)
    assert.equal(parsed.scenarios.F.modelRequests.candidateMedianMainAux, 1)
    assert.equal(parsed.scenarios.F.modelRequests.totalRequestsComplete, true)
    assert.equal(parsed.scenarios.F.bothSuccessEndToEnd.baselineMedianMs, 610)

    // 混侧目录传给 --baseline 必须非零退出
    const cMix = cli(['compare', '--protocol', pBothFile, '--baseline', b1, '--baseline', c1, '--candidate', c1, '--candidate', c2dir])
    assert.notEqual(cMix.status, 0, 'baseline 参数里混入 side=candidate 目录必须拒绝')
    assert.match(cMix.stderr + cMix.stdout, /混侧|side/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
  assert.equal(existsSync(root), false)
})

test('任务包生成无副作用（只写一个纯数据 JSON 与回执契约），lab-run 明确拒绝且零副作用', () => {
  const root = mkdtempSync(join(tmpdir(), 'v30-pkg-test-'))
  try {
    const pFile = join(root, 'p.json')
    const protocol = sealProtocol(createProtocol({
      model: { provider: 'provA', model: 'modelX', reasoningEffort: 'low' },
      costCap: { maxTotalTokens: 60000, approvedBudget: false }, pairsPerScenario: 2,
    }))
    writeFileSync(pFile, JSON.stringify(protocol, null, 2))

    const outDir = join(root, 'pkg-slot2')
    const slot2RoundToken = protocol.slots.find(s => s.slot === 'slot-0002').roundToken
    const r = cli(['prepare-package', '--protocol', pFile, '--slot', 'slot-0002', '--out', outDir])
    assert.equal(r.status, 0, r.stderr + r.stdout)
    assert.deepEqual(readdirSync(outDir), ['task-package.json'], '任务包目录只包含一个 task-package.json，无任何脚本或日志')
    const pkg = JSON.parse(readFileSync(join(outDir, 'task-package.json'), 'utf8'))
    assert.equal(pkg.schemaVersion, 1)
    assert.equal(pkg.scenario, 'D0')
    assert.equal(pkg.round, 1)
    assert.equal(pkg.side, 'baseline')
    assert.equal(pkg.slot, 'slot-0002')
    assert.equal(pkg.roundToken, slot2RoundToken)
    assert.equal(pkg.pairKey, protocol.slots.find(s => s.slot === 'slot-0002').pairKey)
    assert.ok(Number.isSafeInteger(pkg.positionInPair))
    assert.equal(pkg.protocolSha256, protocol.seal.sha256)
    assert.equal(pkg.environment.dshVersion, '0.3.0-rc.4')
    assert.equal(pkg.environment.plusCommit, BASELINE_ENV.plusCommit)
    assert.equal(pkg.environment.systemInput, false)
    assert.equal(pkg.environment.sessionLocked, false)
    assert.equal(pkg.budget.maxTotalTokens, 60000)
    assert.ok(pkg.receiptContract.requiredFiles.some(f => f.includes('session.v4.jsonl')))
    assert.ok(pkg.receiptContract.prohibitedInputs.some(x => x.includes('analysis.json')))
    assert.ok(pkg.receiptContract.cleanupRule.includes('remaining'))
    assert.match(JSON.stringify(pkg.receiptContract), /dedicatedRequests/)
    const raw = JSON.stringify(pkg)
    for (const forbidden of ['userQuestions', 'cordis.patch.yml', 'pnpm', 'spawn', 'DSH_CUA_CONSENT']) {
      assert.ok(!raw.includes(forbidden), '任务包不得携带自动安装/授权脚本片段: ' + forbidden)
    }

    // 纯函数路径与参数校验
    const pF = createTaskPackage({ protocol, scenario: 'F', round: 2 })
    assert.equal(pF.scenario, 'F')
    assert.equal(pF.round, 2)
    assert.equal(pF.roundToken, protocol.slots.find(s => s.scenario === 'F' && s.round === 2 && s.side === 'baseline').roundToken)
    assert.ok(pF.task.requiredInputs.includes('windowTitle'))
    assert.throws(() => createTaskPackage({ protocol, scenario: 'F', roundToken: '' }), /roundToken/)
    assert.throws(() => createTaskPackage({ protocol, slot: 'slot-9999', roundToken: 'r-fpkg1' }), /slot/)
    assert.throws(() => writeTaskPackage(pF, outDir), /已存在|拒绝覆盖/)

    // lab-run 任何参数下都明确拒绝且零副作用（包括伪造机器名与旧批准标志）
    const workRoot = join(root, 'must-never-be-created')
    for (const extra of [
      [],
      ['--i-accept-lab-run', '--scenario', 'F', '--work-root', workRoot, '--plus-dir', join(root, 'plus'), '--install-root', join(root, 'dsh')],
      ['--protocol', pFile, '--scenario', 'F', '--work-root', workRoot],
    ]) {
      const before = readdirSync(root).sort()
      const lr = cli(['lab-run', ...extra], { COMPUTERNAME: 'DSH-CUA-WIN11' })
      assert.notEqual(lr.status, 0, 'lab-run 必须非零拒绝')
      assert.match(lr.stderr + lr.stdout, /prepare-package|未接入/)
      assert.equal(existsSync(workRoot), false, 'lab-run 不得创建任何目录')
      assert.deepEqual(readdirSync(root).sort(), before, 'lab-run 不得产生任何文件副作用')
    }

    // 源码静态核验：run.mjs 不含子进程发起与自动安装/授权脚本
    const src = readFileSync(join(import.meta.dirname, 'run.mjs'), 'utf8')
    for (const bad of ['node:child_process', 'spawnSync', 'spawn(', 'LAB_CONSENT_JS', 'CUA_BUNDLE_PATCH', 'sessionLogPath']) {
      assert.ok(!src.includes(bad), 'run.mjs 不应残留直接实机发起或越权脚本: ' + bad)
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
  assert.equal(existsSync(root), false)
})

test('costCap 核对与实际费用未知如实记 null，超 token 上限标 costCapExceeded', async () => {
  const root = mkdtempSync(join(tmpdir(), 'v30-cost-test-'))
  const pdir = join(root, 'p')
  try {
    const s = cli(['seal', '--provider', 'provA', '--model', 'modelX', '--pairs', '1', '--max-tokens', '100', '--out', pdir])
    assert.equal(s.status, 0, s.stderr)
    const protocol = JSON.parse(readFileSync(join(pdir, 'protocol.json'), 'utf8'))
    const card = makeTaskCard('F', { roundToken: 'r-cost1', windowTitle: 'dsh-cua forms cost01' })
    const receipt = {
      title: 'dsh-cua forms cost01', provenance: 'measured',
      state: { text1: card.expected.fields.text1, button1: '1' },
      events: [
        { field: 'text1', value: card.expected.fields.text1, via: 'TextChanged', at: 10 },
        { field: 'button1', value: '1', via: 'Click', at: 20 },
      ],
      cleanup: { cleaned: true, remaining: [] },
    }
    const identity = {
      side: 'baseline', dshVersion: '0.3.0-rc.4', plusVersion: '0.2.2', plusCommit: 'e417c971cffff76ce776121b6bb4977cb0375591',
      provider: { entryId: 'cua-plus-windows', uniqueServer: true, helperPath: 'h.exe', expectedHelperPath: 'h.exe', systemInput: false, sessionLocked: false, windowsProviderCount: 1 },
      model: { provider: 'provA', model: 'modelX', reasoningEffort: null },
    }
    const base = { card, receipt, identity, protocol }
    const ok = assessEvidence({ ...base, timing: { models: { main: { usage: { inputTokens: 50, outputTokens: 20, totalTokens: 70 }, usageComplete: true } } } })
    assert.equal(ok.cost.actualCostAmount, null)
    assert.equal(ok.cost.withinTokenCap, true)
    const over = assessEvidence({ ...base, timing: { models: { main: { usage: { inputTokens: 90, outputTokens: 30, totalTokens: 120 }, usageComplete: true } } } })
    assert.equal(over.cost.withinTokenCap, false)
    assert.equal(over.cost.budgetExceeded, true)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('self-check 离线小样本复跑：覆盖通过/旧文件/错号/重复点击/超时，计时与清理可核对且全标 replay', () => {
  const root = mkdtempSync(join(tmpdir(), 'v30-selfcheck-'))
  const outDir = join(root, 'batch')
  try {
    const r = cli(['self-check', '--out', outDir])
    assert.equal(r.status, 0, r.stderr + r.stdout)
    const summary = JSON.parse(readFileSync(join(outDir, 'self-check.json'), 'utf8'))
    assert.equal(summary.provenance, 'replay')
    assert.equal(summary.isMeasuredBaseline, false)
    assert.ok(summary.runs.length >= 7)
    for (const item of summary.runs) {
      assert.equal(item.expectationMet, true, '复跑小样本的期望判定与实际一致: ' + JSON.stringify(item))
      assert.equal(item.provenance, 'replay')
      assert.equal(item.cleanupCleaned, true)
    }
    assert.ok(summary.runs.some(x => x.scenario === 'F' && x.taskSuccess))
    assert.ok(summary.runs.some(x => x.scenario === 'D0' && x.taskSuccess))
    assert.ok(summary.runs.some(x => x.scenario === 'D1' && x.taskSuccess))
    assert.ok(summary.runs.some(x => x.timedOut === true))
    assert.equal(summary.measuredComparisonRejected, true, '必须实测验证 measured 汇总拒绝这批 replay')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
  assert.equal(existsSync(root), false)
})