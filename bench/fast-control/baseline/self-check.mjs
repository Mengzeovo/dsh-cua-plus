// 离线合成小样本自检（独立模块，不与 CLI 入口耦合；只写指定输出目录）。
import { writeFileSync, existsSync, mkdirSync, utimesSync } from 'node:fs'
import { zstdCompressSync } from 'node:zlib'
import { join, resolve } from 'node:path'
import { makeTaskCard } from './tasks.mjs'
import { BASELINE_ENV, createProtocol, sealProtocol } from './protocol.mjs'
import { summarizeRuns } from './compare.mjs'
import { analyzeRunDirectory } from './analyze.mjs'
import { startDocSite, snapshotDownloadDir, snapshotPreexisting } from './fixtures.mjs'
import { makePdfBuffer } from './pdf.mjs'

// —— 离线小样本自检（纯回放合成样本，不触碰桌面或个人会话） ——
export async function runSelfCheck(outDir) {
  const dir = resolve(outDir)
  if (existsSync(dir)) throw new Error('self-check 输出目录已存在，请换一个空路径: ' + dir)
  mkdirSync(dir, { recursive: true })
  const protocol = sealProtocol(createProtocol({
    model: { provider: 'provReplay', model: 'modelReplay', reasoningEffort: 'low' },
    costCap: { maxTotalTokens: 500000, approvedBudget: true }, pairsPerScenario: 2,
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
      const slot = protocol.slots.find(s => s.scenario === 'F' && s.round === 1 && s.side === 'baseline')
      const card = makeTaskCard('F', { roundToken: slot.roundToken, windowTitle: 'D3-F-' + slot.roundToken })
      const val = card.expected.fields.text1
      return { card, receipt: { title: card.windowTitle, provenance: 'replay', round: slot.round, slot: slot.slot, pairKey: slot.pairKey, positionInPair: slot.positionInPair, protocolSha256: protocol.seal.sha256, cardSha256: card.cardSha256, roundStartedAtMs: Date.now() - 60000, state: { text1: val, button1: '1' }, events: [{ field: 'ready', value: 'forms', via: 'Shown' }, { field: 'text1', value: val, via: 'TextChanged' }, { field: 'button1', value: '1', via: 'Click' }], cleanup: { cleaned: true, remaining: [] } } }
    } },
    { name: '02-f-dup-click', kind: 'F', expectPass: false, build: async () => {
      const slot = protocol.slots.find(s => s.scenario === 'F' && s.round === 2 && s.side === 'baseline')
      const card = makeTaskCard('F', { roundToken: slot.roundToken, windowTitle: 'D3-F-' + slot.roundToken })
      const val = card.expected.fields.text1
      return { card, receipt: { title: card.windowTitle, provenance: 'replay', round: slot.round, slot: slot.slot, pairKey: slot.pairKey, positionInPair: slot.positionInPair, protocolSha256: protocol.seal.sha256, cardSha256: card.cardSha256, roundStartedAtMs: Date.now() - 60000, state: { text1: val, button1: '2' }, events: [{ field: 'text1', value: val, via: 'TextChanged' }, { field: 'button1', value: '1', via: 'Click' }, { field: 'button1', value: '2', via: 'Click' }], cleanup: { cleaned: true, remaining: [] } } }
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
      const slot = protocol.slots.find(s => s.scenario === dc.scenario && s.round === 1 && s.side === 'baseline')
      const site = await startDocSite({ roundToken: slot.roundToken })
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
      const receipt = { provenance: 'replay', roundStartedAtMs: Date.now() - 60_000, files: snapshotDownloadDir(dl), preexisting: pre, pageEvents: events, cleanup: { cleaned: closedOk, remaining: closedOk ? [] : ['site'] }, stoppedBy: dc.timeout ? 'timeout' : null, round: slot.round, slot: slot.slot, pairKey: slot.pairKey, positionInPair: slot.positionInPair, protocolSha256: protocol.seal.sha256 }
      const ctx = { roundToken: site.roundToken, docNumbers: site.docNumbers, downloadDir: dl, expectedDocs: site.targetDocs }
      if (dc.scenario === 'D0') ctx.pageUrls = site.targetDocs.map(d => d.pageUrl)
      else ctx.indexUrl = site.indexUrl
      const card = makeTaskCard(dc.scenario, ctx)
      receipt.cardSha256 = card.cardSha256
      return { card, receipt, timeout: dc.timeout === true }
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
      { type: 'request/header', seq: 0, time: startT + 5, data: { turn: 1, header: { config: { provider: 'provReplay', model: 'modelReplay', reasoningEffort: 'low' } } } },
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
  return { ...summary, outFile: join(dir, 'self-check.json') }
}
