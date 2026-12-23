import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { zstdCompressSync } from 'node:zlib'
import { startDocSite, snapshotDownloadDir, snapshotPreexisting } from './fixtures.mjs'
import { analyzeRunDirectory } from './run.mjs'
import { makeTaskCard } from './tasks.mjs'
import { createProtocol, sealProtocol, verifyProtocol } from './protocol.mjs'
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

test('run.mjs seal / analyze / compare：封存防覆盖、多帧 zstd 会话解析、回放样本被 compare 拒绝', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'v30-cli-test-'))
  const pdir = join(root, 'proto')
  try {
    const s1 = cli(['seal', '--provider', 'provA', '--model', 'modelX', '--effort', 'low', '--pairs', '2', '--max-tokens', '50000', '--out', pdir])
    assert.equal(s1.status, 0, s1.stderr + s1.stdout)
    const pFile = join(pdir, 'protocol.json')
    const protocol = JSON.parse(readFileSync(pFile, 'utf8'))
    assert.equal(verifyProtocol(protocol), true)

    // 封存后拒绝覆盖成不同模型（除非显式 --force）
    const s2 = cli(['seal', '--provider', 'provA', '--model', 'other', '--effort', 'low', '--out', pdir])
    assert.notEqual(s2.status, 0, '已封存协议不得被静默覆盖')
    assert.match(s2.stderr, /已存在|拒绝覆盖/)

    const token = 'r-an001'
    const runDir = join(root, 'run-replay-1')
    mkdirSync(runDir)
    const dlDir = join(runDir, 'downloads')
    mkdirSync(dlDir)
    const site = await startDocSite({ roundToken: token })
    try {
      for (const d of site.targetDocs) {
        const r = await fetch(d.downloadUrl)
        writeFileSync(join(dlDir, d.fileName), Buffer.from(await r.arrayBuffer()))
      }
      const card = makeTaskCard('D1', { roundToken: token, docNumbers: site.docNumbers, downloadDir: dlDir, expectedDocs: site.targetDocs, indexUrl: site.indexUrl })
      writeFileSync(join(runDir, 'card.json'), JSON.stringify(card, null, 2))
      const T = 1_700_000_000_000
      const receipt = {
        provenance: 'replay', roundStartedAtMs: T, files: snapshotDownloadDir(dlDir), pageEvents: site.events.map(e => ({ ...e, at: T + 100 })),
        cleanup: { cleaned: true, remaining: [] }, stoppedBy: null, round: 1, slot: 'slot-0001',
      }
      writeFileSync(join(runDir, 'receipt.json'), JSON.stringify(receipt, null, 2))
      const identity = {
        side: 'baseline', dshVersion: '0.3.0-rc.4', plusVersion: '0.2.2', plusCommit: 'e417c971cffff76ce776121b6bb4977cb0375591',
        provider: { entryId: 'cua-plus-windows', uniqueServer: true, helperPath: 'C:/plus/h.exe', expectedHelperPath: 'C:/plus/h.exe', systemInput: false, sessionLocked: false, windowsProviderCount: 1 },
        model: { provider: 'provA', model: 'modelX', reasoningEffort: 'low' },
      }
      writeFileSync(join(runDir, 'identity.json'), JSON.stringify(identity, null, 2))

      const lines = [
        { type: 'session', version: 4, id: 'sess-an-1', createdAt: T, cwd: runDir, agentPreset: 'ptc' },
        { type: 'turn/start', seq: 0, time: T, data: { turn: 1 } },
        { type: 'step/start', seq: 1, time: T + 10, data: { turn: 1, step: 1 } },
        { type: 'assistant/message', seq: 2, time: T + 600, data: { turn: 1, step: 1, message: { role: 'assistant', source: { kind: 'model', provider: 'provA', model: 'modelX' }, content: [{ type: 'text', text: 'ok' }] }, stream: [{ type: 'chunk', time: T + 200, chunk: { type: 'block-start', blockType: 'text' } }, { type: 'chunk', time: T + 550, chunk: { type: 'finish' } }], usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } } },
        { type: 'step/end', seq: 3, time: T + 600, data: { turn: 1, step: 1 } },
        { type: 'turn/end', seq: 4, time: T + 610, data: { turn: 1, reason: { kind: 'completed' } } },
      ].map(x => JSON.stringify(x)).join('\n') + '\n'
      writeFileSync(join(runDir, 'session.v4.jsonl.zstd'), zstdCompressSync(Buffer.from(lines, 'utf8')))
      const hostNd = [
        { type: 'session', sessionId: 'sess-an-1', cwd: runDir },
        { type: 'final', sessionId: 'sess-an-1', reason: { kind: 'completed' }, text: 'ok' },
      ].map(x => JSON.stringify(x)).join('\n') + '\n'
      writeFileSync(join(runDir, 'host.jsonl'), hostNd)

      const report = analyzeRunDirectory(runDir, { protocol })
      assert.equal(report.assessment.result.pass, true)
      assert.equal(report.assessment.evidenceComplete, true)
      assert.equal(report.assessment.provenance, 'replay')
      assert.equal(report.assessment.usableAsMeasuredBaseline, false)
      assert.equal(report.timing.endToEndMs, 610)
      assert.equal(report.timing.crossCheck.ok, true)
      assert.equal(report.run.protocolSha256, protocol.seal.sha256)

      const a = cli(['analyze', '--protocol', pFile, '--run', runDir])
      assert.equal(a.status, 0, a.stderr + a.stdout)
      assert.ok(existsSync(join(runDir, 'analysis.json')))

      const c = cli(['compare', '--protocol', pFile, '--baseline', runDir])
      assert.notEqual(c.status, 0, '回放样本不能进入 measured compare')
      assert.match(c.stderr + c.stdout, /provenance|回放/)
    } finally { await site.close() }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
  assert.equal(existsSync(root), false)
})

test('lab-run 安全门禁：未确认、非授权 VM、或开启系统输入环境变量时在产生任何副作用前拒绝', () => {
  const root = mkdtempSync(join(tmpdir(), 'v30-gate-test-'))
  try {
    const protoFile = join(root, 'p.json')
    writeFileSync(protoFile, JSON.stringify(sealProtocol(createProtocol({
      model: { provider: 'p', model: 'm' }, costCap: { maxTotalTokens: 10000 }, pairsPerScenario: 1,
    }))))
    const run = (extraEnv, extraArgs = []) => {
      const workRoot = join(root, 'should-not-exist-' + Math.random().toString(36).slice(2, 8))
      const r = cli(['lab-run', '--protocol', protoFile, '--scenario', 'F', '--work-root', workRoot, ...extraArgs], extraEnv)
      assert.notEqual(r.status, 0, '门禁必须非零退出')
      assert.equal(existsSync(workRoot), false, '门禁未过不得创建任何目录或文件')
      return r.stderr + r.stdout
    }
    assert.match(run({ COMPUTERNAME: 'DSH-CUA-WIN11' }), /i-accept-lab-run|门禁/) // 显式不带 --i-accept-lab-run
    assert.match(run({ COMPUTERNAME: 'DAILY-PC' }, ['--i-accept-lab-run']), /DSH-CUA-WIN11/)
    assert.match(run({ COMPUTERNAME: 'DSH-CUA-WIN11', DSH_CUA_ALLOW_INPUT: '1' }, ['--i-accept-lab-run']), /DSH_CUA_ALLOW_INPUT/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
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
