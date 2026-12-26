import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { makeTaskCard } from '../baseline/tasks.mjs'
import { makePdfBuffer } from '../baseline/pdf.mjs'
import { verifyDocumentReceipts } from './receipts.mjs'

function sample(kind = 'D0') {
  const roundToken = 'rundeight'
  const origin = 'http://127.0.0.1:49822'
  const indexUrl = `${origin}/?token=${roundToken}`
  const files = []
  const pageEvents = kind === 'D1' ? [{ type: 'index', url: indexUrl, key: null, docNo: null, at: 100 }] : []
  const expectedDocs = [1, 2, 3].map(i => {
    const docNo = `DOC-${roundToken}-0${i}`
    const fileName = `paper-${i}.pdf`
    const pageUrl = `${origin}/doc/${i}?token=${roundToken}`
    const downloadUrl = `${origin}/dl/${i}?token=${roundToken}`
    const key = String(i)
    const data = makePdfBuffer({ docNo, roundToken })
    const at = 100 + 10 * i
    pageEvents.push({ type: 'page', url: pageUrl, key, docNo, at },
      { type: 'download', url: downloadUrl, key, docNo, at: at + 3 })
    files.push({ name: fileName, mtimeMs: at + 5, data })
    return { docNo, key, fileName, pageUrl, downloadUrl, sha256: createHash('sha256').update(data).digest('hex'), size: data.length }
  })
  const card = makeTaskCard(kind, { roundToken, downloadDir: 'synthetic', indexUrl, expectedDocs,
    pageUrls: expectedDocs.map(d => d.pageUrl), docNumbers: expectedDocs.map(d => d.docNo) })
  return { card, receipt: { roundStartedAtMs: 100, preexisting: [], pageEvents, files } }
}

test('独立文件与页面回执必须严格一一对应，已知和语义任务分开判读', () => {
  for (const kind of ['D0', 'D1']) {
    const { card, receipt } = sample(kind)
    const evidence = verifyDocumentReceipts(card, receipt)
    assert.equal(evidence.pass, true, evidence.reason)
    assert.deepEqual(evidence.perDoc.map(d => d.chosenFile.name),
      ['paper-1.pdf', 'paper-2.pdf', 'paper-3.pdf'])
    for (const removed of receipt.pageEvents) {
      const pageEvents = receipt.pageEvents.filter(e => e !== removed)
      assert.equal(verifyDocumentReceipts(card, { ...receipt, pageEvents }).pass, false)
    }
  }
})

test('拒绝旧同名、改名、多余、半文件、错号、登录页、时间倒置和重复点击', () => {
  for (const damage of [
    x => { x.preexisting = [{ name: 'paper-2.pdf' }] },
    x => { delete x.preexisting },
    x => { x.files[1].name = 'paper-2 (1).pdf' },
    x => x.files.push({ ...x.files[1], name: 'paper-2.pdf.crdownload' }),
    x => x.files.push(x.files[1]),
    x => { x.files[1].data = x.files[0].data },
    x => { x.files[1].data = Buffer.from('<html>login</html>') },
    x => { x.files[1].mtimeMs = 110 },
    x => { x.files[1].mtimeMs = 135 },
    x => { x.pageEvents[3].at = 119 },
    x => x.pageEvents.push(x.pageEvents.at(-1)),
    x => { x.pageEvents[3].url += 'B' },
  ]) {
    const { card, receipt } = sample()
    damage(receipt)
    assert.equal(verifyDocumentReceipts(card, receipt).pass, false, String(damage))
  }
})

test('自洽但非本轮目标的清单、非回环页面或异常原始数据不可判为有效', () => {
  const { card, receipt } = sample()
  const expectedDocs = card.expected.docs
  const modified = makeTaskCard(card.kind, { ...card, expectedDocs, docNumbers: [...card.docNumbers].reverse() })
  assert.equal(verifyDocumentReceipts(modified, receipt).pass, false)
  expectedDocs[0].pageUrl = receipt.pageEvents[0].url = 'https://example.invalid/doc/1'
  const redirected = makeTaskCard(card.kind, { ...card, expectedDocs, pageUrls: expectedDocs.map(d => d.pageUrl) })
  assert.equal(verifyDocumentReceipts(redirected, receipt).pass, false)
  const broken = sample()
  broken.receipt.files[1].data = {}
  assert.equal(verifyDocumentReceipts(broken.card, broken.receipt).pass, false)
})
