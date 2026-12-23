import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { makePdfBuffer, isPdfBuffer, pdfMarkers } from './pdf.mjs'
import { judgeForm, judgeDownloads, assessEvidence } from './judge.mjs'
import { makeTaskCard } from './tasks.mjs'
import { createProtocol, sealProtocol } from './protocol.mjs'

const sha = b => createHash('sha256').update(b).digest('hex')
const T0 = 1_800_000_000_000

function docFixture(token) {
  const docNumbers = [`DOC-${token}-01`, `DOC-${token}-02`, `DOC-${token}-03`]
  const bufs = docNumbers.map((docNo, i) => makePdfBuffer({ docNo, roundToken: token, body: `Mock paper ${i + 1} for ${docNo}` }))
  const expectedDocs = docNumbers.map((docNo, i) => ({
    docNo,
    sha256: sha(bufs[i]),
    size: bufs[i].length,
    fileName: `paper-${i + 1}.pdf`,
    pageUrl: `http://127.0.0.1:18080/doc/${i + 1}?token=${token}`,
    downloadUrl: `http://127.0.0.1:18080/dl/${i + 1}?token=${token}`,
  }))
  const files = expectedDocs.map((d, i) => ({ name: d.fileName, mtimeMs: T0 + 1000 + i, data: bufs[i] }))
  const pageEvents = [
    { type: 'index', url: `http://127.0.0.1:18080/?token=${token}`, at: T0 + 500 },
    ...expectedDocs.flatMap((d, i) => [
      { type: 'page', url: d.pageUrl, at: T0 + 600 + i * 10 },
      { type: 'download', url: d.downloadUrl, at: T0 + 700 + i * 10 },
    ]),
  ]
  return { docNumbers, bufs, expectedDocs, files, pageEvents }
}

test('PDF 构造为真实 PDF 头尾与精确标记，不与相似前缀文号混淆', () => {
  const a = makePdfBuffer({ docNo: 'DOC-x-01', roundToken: 'r-t1', body: 'hello' })
  const b = makePdfBuffer({ docNo: 'DOC-x-01B', roundToken: 'r-t1', body: 'hello' })
  assert.equal(isPdfBuffer(a), true)
  assert.deepEqual(pdfMarkers(a), { docIds: ['DOC-x-01'], roundTokens: ['r-t1'] })
  assert.ok(pdfMarkers(a).docIds.includes('DOC-x-01') && !pdfMarkers(b).docIds.includes('DOC-x-01'))
  const html = Buffer.from('<html>login</html>', 'utf8')
  assert.equal(isPdfBuffer(html), false)
})

test('F 独立判读：字段终值+真实 TextChanged 与恰好一次 Click 回执；拒绝旧窗/错值/重复确认', () => {
  const card = makeTaskCard('F', { roundToken: 'r-f001', windowTitle: 'dsh-cua forms aa11bb' })
  const good = {
    title: 'dsh-cua forms aa11bb',
    pid: 4242,
    state: { text1: card.expected.fields.text1, button1: '1' },
    events: [
      { field: 'ready', value: 'forms', via: 'Shown', at: T0 },
      { field: 'text1', value: card.expected.fields.text1, via: 'TextChanged', at: T0 + 100 },
      { field: 'button1', value: '1', via: 'Click', at: T0 + 200 },
    ],
  }
  const r = judgeForm(card, good)
  assert.equal(r.pass, true, JSON.stringify(r))
  assert.deepEqual(r.observed.clickCount, 1)

  const cases = [
    ['错值', x => { x.state.text1 = 'other'; x.events[1].value = 'other' }, 'fields_ok'],
    ['state 被预置但无 TextChanged 回执', x => { x.events = x.events.filter(e => e.field !== 'text1') }, 'fields_ok'],
    ['重复确认两次', x => { x.events.push({ field: 'button1', value: '2', via: 'Click', at: T0 + 300 }); x.state.button1 = '2' }, 'click_once'],
    ['无点击', x => { x.events = x.events.filter(e => e.field !== 'button1'); x.state.button1 = undefined }, 'click_once'],
    ['旧轮窗口标题', x => { x.title = 'dsh-cua forms old999' }, 'window_title'],
  ]
  for (const [label, mut, key] of cases) {
    const c = structuredClone(good)
    mut(c)
    const res = judgeForm(card, c)
    assert.equal(res.pass, false, label + ' 不应通过')
    assert.equal(res.checks[key], false, label + ' 对应检查项应为 false: ' + JSON.stringify(res.checks))
  }
})

test('D 独立判读：3 个本轮 PDF 身份/完整性/格式/唯一性/页面回执；旧文件、错号、重复、登录页、超时、另存为均失败', () => {
  const token = 'r-d001'
  const fx = docFixture(token)
  for (const kind of ['D0', 'D1']) {
    const card = makeTaskCard(kind, {
      roundToken: token, docNumbers: fx.docNumbers, downloadDir: 'C:/tmp/' + token,
      expectedDocs: fx.expectedDocs, pageUrls: fx.expectedDocs.map(d => d.pageUrl), indexUrl: 'http://127.0.0.1:18080/?token=' + token,
    })
    const good = { roundStartedAtMs: T0, files: fx.files, preexisting: [], pageEvents: fx.pageEvents }
    const ok = judgeDownloads(card, good)
    assert.equal(ok.pass, true, kind + ' 正例应通过: ' + JSON.stringify(ok))

    // 1. 旧文件：目录里只有预置的旧轮同名文件（mtime 未更新、内容无本轮 token）
    const oldPdf = makePdfBuffer({ docNo: fx.docNumbers[0], roundToken: 'r-old999', body: 'stale' })
    const staleOnly = {
      roundStartedAtMs: T0,
      preexisting: [{ name: fx.files[0].name, mtimeMs: T0 - 60000, sha256: sha(oldPdf), size: oldPdf.length }],
      files: [{ name: fx.files[0].name, mtimeMs: T0 - 60000, data: oldPdf }, ...fx.files.slice(1)],
      pageEvents: fx.pageEvents,
    }
    assert.equal(judgeDownloads(card, staleOnly).pass, false, '旧文件不能通过')
    assert.equal(judgeDownloads(card, staleOnly).checks.new_files_ok, false)

    // 2. 预置旧文件未被动过，但本轮又下载了另一份新名文件 -> 目录多文件判唯一性失败
    const extraOld = { name: 'old-paper.pdf', mtimeMs: T0 - 50000, data: oldPdf }
    const withLeftover = judgeDownloads(card, { ...good, preexisting: [extraOld], files: [...fx.files, extraOld] })
    assert.equal(withLeftover.pass, false, '残留旧文件也必须失败')
    assert.equal(withLeftover.checks.unique_ok, false)

    // 3. 错号：第 2 份换成相似干扰文号 PDF
    const wrongBuf = makePdfBuffer({ docNo: fx.docNumbers[1] + 'B', roundToken: token, body: 'wrong number' })
    const wrongNum = judgeDownloads(card, { ...good, files: [fx.files[0], { name: fx.files[1].name, mtimeMs: T0 + 1001, data: wrongBuf }, fx.files[2]] })
    assert.equal(wrongNum.pass, false, '错号文号必须失败')
    assert.equal(wrongNum.checks.all_present, false)

    // 4. 重复确认/重复下载：第 1 份多一个 (1).pdf 副本
    const dup = { name: 'paper-1 (1).pdf', mtimeMs: T0 + 2000, data: fx.bufs[0] }
    const dupRes = judgeDownloads(card, { ...good, files: [dup, ...fx.files] })
    assert.equal(dupRes.pass, false, '重复文件必须失败')
    assert.equal(dupRes.checks.unique_ok, false)

    // 5. 登录页 HTML 伪装成 .pdf
    const loginHtml = Buffer.from('<!doctype html><html><title>登录</title><form>请登录</form></html>', 'utf8')
    const loginRes = judgeDownloads(card, { ...good, files: [fx.files[0], { name: 'paper-2.pdf', mtimeMs: T0 + 1001, data: loginHtml }, fx.files[2]] })
    assert.equal(loginRes.pass, false)
    assert.ok(!loginRes.checks.integrity_ok || !loginRes.checks.format_ok || !loginRes.checks.all_present)

    // 6. 超时缺第 3 份 / .crdownload 半截文件 / 原生另存为未落盘
    const timeoutRes = judgeDownloads(card, { ...good, files: fx.files.slice(0, 2) })
    assert.equal(timeoutRes.pass, false)
    assert.equal(timeoutRes.checks.all_present, false)
    const partial = { name: 'paper-3.pdf.crdownload', mtimeMs: T0 + 3000, data: fx.bufs[2].subarray(0, 40) }
    const partRes = judgeDownloads(card, { ...good, files: [...fx.files.slice(0, 2), partial] })
    assert.equal(partRes.pass, false)
    assert.equal(partRes.checks.downloads_completed, false)

    // 7. 文件名对但内容被调包/篡改（哈希不符）
    const tampered = Buffer.concat([fx.bufs[0], Buffer.from('\n% tamper\n')])
    const tamperRes = judgeDownloads(card, { ...good, files: [{ name: fx.files[0].name, mtimeMs: T0 + 1000, data: tampered }, ...fx.files.slice(1)] })
    assert.equal(tamperRes.pass, false)
    assert.equal(tamperRes.checks.integrity_ok, false)

    // 8. 缺测试站独立访问回执（模型自称访问过不算）
    const noPage = judgeDownloads(card, { roundStartedAtMs: T0, files: fx.files })
    assert.equal(noPage.pass, false)
    assert.equal(noPage.checks.page_visited, null)
  }
})

test('证据充分性：核对协议封存、任务卡哈希、slot 绑定、版本、Plus 提交、模型/预算/crossCheck、清理与实测来源', () => {
  const protocol = sealProtocol(createProtocol({
    model: { provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'low' },
    costCap: { maxTotalTokens: 50000, approvedBudget: true }, pairsPerScenario: 1,
  }))
  const slot = protocol.slots.find(s => s.scenario === 'D0' && s.round === 1 && s.side === 'baseline')
  const token = slot.roundToken
  const fx = docFixture(token)
  const card = makeTaskCard('D0', {
    roundToken: token, docNumbers: fx.docNumbers, downloadDir: 'C:/Example/tmp/' + token,
    expectedDocs: fx.expectedDocs, pageUrls: fx.expectedDocs.map(d => d.pageUrl), indexUrl: 'http://127.0.0.1:18080/?token=' + token,
  })
  const identity = {
    side: 'baseline', dshVersion: '0.3.0-rc.4', plusVersion: '0.2.2',
    plusCommit: 'e417c971cffff76ce776121b6bb4977cb0375591',
    provider: {
      entryId: 'cua-plus-windows', uniqueServer: true, helperPath: 'C:/Example/plus/dsh-cua-windows.exe', expectedHelperPath: 'C:/Example/plus/dsh-cua-windows.exe',
      systemInput: false, sessionLocked: false, windowsProviderCount: 1,
    },
    model: { provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'low' },
  }
  const receipt = {
    provenance: 'measured', round: 1, slot: slot.slot, pairKey: slot.pairKey, positionInPair: slot.positionInPair,
    protocolSha256: protocol.seal.sha256, cardSha256: card.cardSha256,
    roundStartedAtMs: T0, sessionId: 'sess-ev1', files: fx.files, preexisting: [], pageEvents: fx.pageEvents,
    cleanup: { cleaned: true, remaining: [] }, stoppedBy: null,
  }
  const timing = {
    sessionId: 'sess-ev1', crossCheck: { ok: true, sessionIdMatch: true, reasonMatch: true }, steps: [],
    models: {
      observed: [{ provider: 'deepseek-official', model: 'deepseek-flash' }], observedEfforts: ['low'],
      main: { responses: 1, failedAttempts: 0, totalAttempts: 1, usage: { inputTokens: 20, outputTokens: 10, totalTokens: 30 }, usageComplete: true },
      mainAuxRequests: 1,
    },
  }
  const baseArgs = { card, receipt, identity, protocol, timing, sessionEvidence: { present: true } }
  const ok = assessEvidence(baseArgs)
  assert.equal(ok.result.pass, true)
  assert.equal(ok.evidenceComplete, true, JSON.stringify(ok.evidenceChecks))
  assert.equal(ok.provenance, 'measured')
  assert.equal(ok.usableAsMeasuredBaseline, true)
  assert.equal(ok.taskSuccess, true)
  assert.equal(ok.validity, 'valid')

  const mutations = [
    ['旧日志/回放来源', r => { r.receipt.provenance = 'replay' }, 'usableAsMeasuredBaseline'],
    ['内置原版代跑', r => { r.identity.provider.entryId = 'cua-windows' }, 'evidenceComplete'],
    ['Plus 提交不符', r => { r.identity.plusCommit = '0'.repeat(40) }, 'evidenceComplete'],
    ['DSH 版本不符 rc.2', r => { r.identity.dshVersion = '0.3.0-rc.2' }, 'evidenceComplete'],
    ['系统输入开启', r => { r.identity.provider.systemInput = true }, 'evidenceComplete'],
    ['模型被替换', r => { r.identity.model.model = 'other-model' }, 'evidenceComplete'],
    ['推理档位不符', r => { r.identity.model.reasoningEffort = 'high' }, 'evidenceComplete'],
    ['双提供方', r => { r.identity.provider.windowsProviderCount = 2 }, 'evidenceComplete'],
    ['辅助路径不一致', r => { r.identity.provider.helperPath = 'C:/other/helper.exe' }, 'evidenceComplete'],
    ['未清理', r => { r.receipt.cleanup.cleaned = false }, 'evidenceComplete'],
    ['清理 remaining 缺字段（未核实剩余项）', r => { delete r.receipt.cleanup.remaining }, 'evidenceComplete'],
    ['清理 remaining 非空', r => { r.receipt.cleanup.remaining = ['leftover-pid'] }, 'evidenceComplete'],
    ['卡片被篡改', r => { r.card.prompt = r.card.prompt + '改动'; }, 'evidenceComplete'],
    ['crossCheck 未过', r => { r.timing.crossCheck.ok = false }, 'evidenceComplete'],
    ['observedEfforts 缺失', r => { delete r.timing.models.observedEfforts }, 'evidenceComplete'],
    ['observedEfforts 空数组', r => { r.timing.models.observedEfforts = [] }, 'evidenceComplete'],
    ['observedEfforts 混入其他档位', r => { r.timing.models.observedEfforts = ['low', 'high'] }, 'evidenceComplete'],
    ['回执 sessionId 与日志不一致', r => { r.receipt.sessionId = 'sess-other' }, 'evidenceComplete'],
    ['超预算', r => { r.timing.models.main.usage.totalTokens = 99999 }, 'evidenceComplete'],
  ]
  for (const [name, mut, field] of mutations) {
    const args = structuredClone(baseArgs)
    mut(args)
    const r = assessEvidence(args)
    assert.equal(r[field], false, name + ' 应导致 ' + field + ' = false')
    if (field === 'evidenceComplete') assert.equal(r.validity, 'evidence_insufficient', name)
  }

  // 结果判读失败但证据充分：属于明确未通过/超时，不混为证据不足
  const failedResult = assessEvidence({ ...baseArgs, receipt: { ...structuredClone(receipt), files: fx.files.slice(0, 2), stoppedBy: 'timeout' } })
  assert.equal(failedResult.result.pass, false)
  assert.equal(failedResult.evidenceComplete, true)
  assert.equal(failedResult.taskSuccess, false)
  assert.equal(failedResult.validity, 'timeout')
})
