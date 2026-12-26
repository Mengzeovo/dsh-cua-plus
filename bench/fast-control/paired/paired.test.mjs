import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { makeTaskCard } from '../baseline/tasks.mjs'
import { makePdfBuffer } from '../baseline/pdf.mjs'
import * as paired from './paired.mjs'
const { sealABC } = paired

const plan = {
  batchId: 'unit-test', scenarios: ['F'], pairsPerScenario: 1, cache: 'cold',
  candidateCommit: '1'.repeat(40), environmentSha256: '2'.repeat(64),
  model: { provider: 'example', model: 'main', reasoningEffort: 'high' },
  light: { provider: 'kimi-coding', model: 'k3.2-flash', reasoningEffort: 'low' },
  costCap: { approvedBudget: true, maxTotalTokens: 1_000_000 },
}

test('三联轮转；同任务同种子，锁定 0.3.0 和同一冻结候选，仅允许独立 Low 路线', () => {
  const p = sealABC({ ...plan, pairsPerScenario: 3 })
  assert.equal(p.slots.map(s => s.group).join(''), 'ABCBCACAB')
  assert.equal(new Set(p.slots.map(s => s.roundToken)).size, 3)
  assert.equal(p.baseline.plusCommit, '7a246ffa411ddca8e5ce6a5c72b78bb8a580baf3')
  assert.equal(p.slots[0].side, 'baseline')
  assert.equal(p.slots[2].side, 'candidate')
  assert.throws(() => sealABC({ ...plan, light: { ...plan.light, reasoningEffort: 'high' } }))
  assert.throws(() => sealABC({ ...plan, model: plan.light }))
})

const sha = data => createHash('sha256').update(data).digest('hex')

// 仅测试用：临时合成已复核结构，不提交或复用任何测量数据。
function fixture(t, change = () => {}, config = plan) {
  const p = sealABC(config)
  const dir = mkdtempSync(join(import.meta.dirname, '.test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const witness = { protocolSha256: p.seal.sha256, runs: {} }
  for (const s of p.slots) {
    const { slot, side, group, round, pairKey, positionInPair, roundToken } = s
    const start = 1800000000000 + Number(slot.slice(5)) * 10000
    const end = start + ({ A: 6000, B: 3000, C: 1500 })[group]
    const sessionId = `fixture-${slot}`
    const binding = { sessionId, slot, group, provenance: 'measured' }
    const docNumbers = [1, 2, 3].map(i => `DOC-${roundToken}-${i}`)
    const pdf = docNumbers.map(docNo => makePdfBuffer({ docNo, roundToken }))
    const indexUrl = 'http://127.0.0.1:8181/index'
    const expectedDocs = docNumbers.map((docNo, i) => ({ docNo, fileName: `${docNo}.pdf`, pageUrl: `${indexUrl}/${i}`,
      downloadUrl: `${indexUrl}/dl/${i}`, sha256: sha(pdf[i]), size: pdf[i].length }))
    const card = makeTaskCard(s.scenario, { roundToken, windowTitle: `Demo-${roundToken}`, timeoutMs: p.timeouts.taskMs,
      expectedDocs, docNumbers, indexUrl, pageUrls: expectedDocs.map(d => d.pageUrl), downloadDir: 'isolated' })
    const value = card.expected.fields?.text1
    const build = (group === 'A' ? 'a' : 'b').repeat(64)
    const identity = { ...binding, side, model: p.model, dshVersion: p.baseline.dshVersion,
      plusVersion: group === 'A' ? '0.3.0' : '0.3.1', plusCommit: group === 'A' ? p.baseline.plusCommit : p.candidateCommit,
      hostBuild: build, guestBuild: build, environmentSha256: plan.environmentSha256, cache: plan.cache, isolated: true,
      provider: { entryId: 'cua-plus-windows', uniqueServer: true, helperPath: 'test.exe', expectedHelperPath: 'test.exe',
        systemInput: false, sessionLocked: false, windowsProviderCount: 1 } }
    const receipt = { ...binding, round, pairKey, positionInPair, protocolSha256: p.seal.sha256, cardSha256: card.cardSha256,
      roundStartedAtMs: start - 20, roundEndedAtMs: end + 20, stoppedBy: 'completed', title: card.windowTitle,
      state: { text1: value, button1: '1' }, events: [{ field: 'text1', value, via: 'TextChanged' },
        { field: 'button1', value: '1', via: 'Click' }], cleanup: { cleaned: true, hostCleaned: true, remaining: [] },
      telemetry: { dedicatedRequests: 0, actualCostAmount: 0.01 } }
    if (s.scenario !== 'F') {
      const urls = expectedDocs.flatMap(d => [d.pageUrl, d.downloadUrl])
      if (s.scenario === 'D1') urls.unshift(indexUrl)
      receipt.preexisting = []
      receipt.files = expectedDocs.map((d, i) => ({ name: d.fileName, mtimeMs: start + 700 + i, data: pdf[i].toString('base64') }))
      receipt.pageEvents = urls.map((url, i) => ({ url, at: start + 300 + i }))
    }
    const tokens = group === 'A' ? 200 : 80
    const event = (type, seq, time, data) => ({ type, seq, time, data: { turn: 1, step: 1, ...data } })
    const session = [
      { type: 'session', version: 4, id: sessionId, createdAt: start },
      event('user/message', 0, start, { source: { kind: 'user' }, content: [{ type: 'text', text: card.prompt }] }),
      event('turn/start', 1, start), event('request/header', 2, start + 1, { header: { config: p.model } }),
      event('step/start', 3, start + 2), event('assistant/message', 4, start + 80, {
        message: { role: 'assistant', source: p.model }, usage: { inputTokens: tokens - 20, outputTokens: 20, totalTokens: tokens },
        stream: [{ type: 'chunk', time: start + 45, chunk: { type: 'block-start' } }] }),
      event('tool/call', 5, start + 81, { name: 'run_code', callId: 'tool1', arguments: '{}' }),
      event('tool/result', 6, end - 20, { message: { role: 'tool', toolCallId: 'tool1', content: [] } }),
      event('step/end', 7, end - 10), event('turn/end', 8, end, { reason: { kind: 'completed' } }),
    ]
    const host = [{ type: 'session', sessionId }, { type: 'final', sessionId, reason: { kind: 'completed' } }]
    const route = { ...binding, mode: { A: 'standard', B: 'local-main', C: 'local-low' }[group],
      taskSha256: card.cardSha256, requests: [], titleTokens: [], verifiedAt: end - 30 }
    if (s.scenario === 'D1' && group !== 'A') {
      const low = group === 'C'
      route.requests.push({ model: low ? plan.light : plan.model, id: slot, readyAt: start + 10, firstAt: start + 25,
        validatedAt: start + 80, recheckedAt: start + 100, dispatchedAt: start + 110,
        ...(low ? { proposalKind: 'choose', audit: { taskId: slot, dedicatedRequests: 1, resolvedRoute: plan.light,
          streamAttempts: 1, outcome: 'proposal', code: 'OK', inFlightAfter: 0, lateResultDiscarded: false,
          durationMs: 70, firstTextMs: 15, usage: { inputTokens: 20, outputTokens: 10 } } } : { sessionSeq: 4 }) })
      receipt.telemetry.dedicatedRequests = low ? 1 : 0
    }
    const trace = { id: slot, sessionId, scenario: 'T1', provenance: { kind: 'real-run' }, clock: { aligned: true, domain: 'unix-ms' },
      windows: { A: { hwnd: 1, windowId: 'a' }, B: { hwnd: 2, windowId: 'b' } },
      foreground: { initialHwnd: 1, independentContinuous: true, trajectory: [start, end].map(observedAt => ({ fromHwnd: 1, toHwnd: 1, observedAt })) },
      pointerChanges: 0, clipboardChanges: 0, unauthorized: 0, postTakeover: 0, misdirected: 0, duplicate: 0,
      actions: ['setValue', 'invoke'].map((method, i) => ({ id: i, method, treeReadAt: start + 105 + i * 100,
        dispatchAt: start + 110 + i * 100, replyAt: start + 130 + i * 100, result: { dispatched: true, foregroundChanged: false } })),
      receipts: receipt.events.map((e, i) => ({ ...e, eventAt: start + 120 + i * 100, observedAt: start + 125 + i * 100, windowHwnd: 2 })),
      outcome: { status: 'completed', expectedSteps: [1, 2], completedSteps: [1, 2] } }
    if (change({ s, card, identity, receipt, session, host, route, trace, start, end }) === false) continue
    mkdirSync(join(dir, slot))
    const files = { 'identity.json': identity, 'card.json': card, 'receipt.json': receipt, 'route.json': route,
      'interference.json': trace, 'session.v4.jsonl': session, 'host.jsonl': host }
    witness.runs[slot] = {}
    for (const [name, obj] of Object.entries(files)) {
      const data = Array.isArray(obj) ? obj.map(e => JSON.stringify(e)).join('\n') : JSON.stringify(obj)
      writeFileSync(join(dir, slot, name), data)
      witness.runs[slot][name] = sha(data)
    }
    writeFileSync(join(dir, slot, 'analysis.json'), 'invalid')
  }
  const index = JSON.stringify(witness)
  writeFileSync(join(dir, 'witness.json'), index)
  return { dir, p, pin: sha(index), read: () => paired.reviewABC(p, dir, sha(index)) }
}

test('只从原始日志重算整任务时间、主模型 token 和请求，单组三联不得宣称提速', t => {
  const r = fixture(t).read()
  assert.deepEqual(r.issues, [])
  assert.deepEqual(r.rows.map(x => [x.group, x.endToEndMs, x.mainTokens, x.totalRequests]),
    [['A', 6000, 200, 1], ['B', 3000, 80, 1], ['C', 1500, 80, 1]])
  assert.equal(r.scenarios.F.successfulTriples, 1)
  assert.equal(r.scenarios.F.speed, '证据不足')
})

test('不给缺组、重标回放、改写原始文件、越过预算和混用环境的样本计算增益', t => {
  const f = fixture(t, ({ s, trace, identity }) => {
    if (s.group === 'A') trace.provenance.kind = 'replay'
    if (s.group === 'B') identity.environmentSha256 = '9'.repeat(64)
    if (s.group === 'C') return false
  })
  const r = f.read()
  assert.deepEqual(r.issues, ['slot-0001:source', 'slot-0002:environment', 'slot-0003:missing-or-invalid'])
  assert.equal(r.scenarios.F.speed, '证据不足')
  assert.throws(() => paired.reviewABC(f.p, f.dir, '0'.repeat(64)))
  writeFileSync(join(f.dir, 'slot-0001', 'receipt.json'), '{}')
  assert.ok(f.read().issues.includes('slot-0001:missing-or-invalid'))
  const b = fixture(t, undefined, { ...plan, costCap: { ...plan.costCap, maxTotalTokens: 350 } }).read()
  assert.ok(b.failures.includes('budget'))
})

test('抢前台、重复确认或剪贴板写入即失败，不被其余完成轮抵消', t => {
  const r = fixture(t, ({ s, trace, receipt }) => {
    if (s.group === 'A') trace.actions[0].method = 'activate'
    if (s.group === 'B') trace.clipboardChanges++
    if (s.group === 'C') receipt.events.push(receipt.events[1])
  }).read()
  assert.ok(r.failures.includes('slot-0001:ACTIVE_FOREGROUND_STEAL'))
  assert.ok(r.failures.includes('slot-0002:clipboardChanges'))
  assert.ok(r.failures.includes('slot-0003:duplicate'))
  assert.equal(r.safety, '未通过')
  assert.equal(r.scenarios.F.successfulTriples, 0)
})

test('D1 主模型判断不重算，Low 判断计入总请求与 token；缺复核或缺用量均不足', t => {
  const config = { ...plan, scenarios: ['D0', 'D1'] }
  const good = fixture(t, undefined, config).read()
  assert.deepEqual(good.issues, [])
  assert.deepEqual(good.rows.slice(-3).map(x => [x.mainTokens, x.totalTokens, x.totalRequests, x.decisionMs]),
    [[200, 200, 1, null], [80, 80, 1, 70], [80, 110, 2, 70]])
  const bad = fixture(t, ({ route, session, s }) => {
    if (s.group === 'A') delete session[5].data.usage.totalTokens
    if (s.group === 'B') route.requests = []
    if (s.group === 'C' && route.requests.length) delete route.requests[0].recheckedAt
  }, config).read()
  assert.equal(bad.scenarios.D1.successfulTriples, 0)
  assert.equal(bad.rows[0].mainTokens, null)
})

test('保留超时分母，只用三方成功同槽计算倍数；正确率回退阻断提速结论', t => {
  const r = fixture(t, ({ s, receipt, trace }) => {
    if (s.group === 'C' && s.round === 1) {
      receipt.stoppedBy = 'timeout'
      trace.outcome = { status: 'stopped', stopReason: 'timeout', expectedSteps: [1, 2], completedSteps: [] }
    }
  }, { ...plan, pairsPerScenario: 31 }).read()
  assert.deepEqual(r.issues, [])
  const f = r.scenarios.F
  assert.equal(f.successfulTriples, 30)
  assert.equal(f.groups.C.timeouts, 1)
  assert.equal(f.groups.C.successRate, 30 / 31)
  assert.equal(f.groups.C.endToEndMs.p95, 1500)
  assert.equal(f.AtoC.speedup, 4)
  assert.equal(f.BtoC.speedup, 2)
  assert.equal(f.AtoC.mainTokenReduction, 0.6)
  assert.equal(f.AtoC.requestReduction, 0)
  assert.equal(f.correctness, '未通过')
  assert.equal(f.speed, '未通过')
  assert.equal(r.coverage, '证据不足')
})

test('CLI 只能封存和离线比较；漏见证、错序、换构建、改过任务均不可采信', async t => {
  const { cli } = await import('./run.mjs')
  const f = fixture(t, ({ s, identity, session, receipt }) => {
    if (s.group === 'B') { identity.guestBuild = identity.hostBuild = 'e'.repeat(64); session[1].data.content[0].text = 'other' }
    if (s.group === 'C') receipt.cleanup.remaining = ['test.exe']
  })
  const config = join(f.dir, 'plan.json'), sealed = join(f.dir, 'protocol.json')
  writeFileSync(config, JSON.stringify(plan))
  const p = cli(['seal', config])
  assert.equal(p.exitCode, 0)
  writeFileSync(sealed, JSON.stringify(p.report))
  assert.equal(cli(['compare', sealed, f.dir]).exitCode, 2)
  assert.equal(cli(['lab-run', config]).exitCode, 2)
  const result = cli(['compare', sealed, f.dir, f.pin])
  assert.equal(result.exitCode, 2)
  assert.ok(result.report.issues.includes('mixed-build'))
  assert.ok(result.report.issues.includes('slot-0002:prompt'))
  assert.ok(result.report.issues.includes('slot-0003:cleanup'))
  assert.equal(result.report.scenarios.F.AtoC, null)
})

test('不能把 C 组模型自报、迟到结果或混用路线充作正式 Low 判断', t => {
  const r = fixture(t, ({ route, s }) => {
    if (s.group === 'C') {
      route.requests[0].audit.resolvedRoute = plan.model
      route.requests[0].audit.lateResultDiscarded = true
    }
  }, { ...plan, scenarios: ['D1'] }).read()
  assert.ok(r.issues.includes('slot-0003:route-audit'))
})

test('构建未换、没有足够靶子事件或时序倒挂，不能按成功计分', t => {
  const f = fixture(t, ({ s, identity, trace }) => {
    identity.hostBuild = identity.guestBuild = 'a'.repeat(64)
    if (s.group === 'B') trace.receipts.pop()
    if (s.group === 'C') trace.receipts[0].eventAt += 5000
  }).read()
  assert.ok(f.issues.includes('same-build'))
  assert.ok(f.issues.includes('slot-0002:target'))
  assert.ok(f.issues.includes('slot-0003:target'))
})

test('失败原因和累计请求单列，即使安全轨迹残缺也不吞掉已证实的越权', t => {
  const r = fixture(t, ({ s, receipt, trace }) => {
    if (s.group === 'A') { trace.unauthorized = 1; delete trace.foreground }
    if (s.group === 'B') receipt.stoppedBy = 'cancelled'
  }).read()
  assert.equal(r.safety, '未通过')
  assert.ok(r.failures.includes('slot-0001:unauthorized'))
  assert.equal(r.rows[1].stoppedBy, 'cancelled')
  assert.equal(r.rows[0].success, false)
  assert.equal(fixture(t).read().totals.requests, 3)
})
