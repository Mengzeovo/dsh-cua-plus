import { judgeDownloads, verifyCardIntegrity } from '../baseline/judge.mjs'

function expectedEvents(card) {
  const events = card.kind === 'D1' ? [{ type: 'index', key: null, docNo: null, url: card.indexUrl }] : []
  for (const { key, docNo, pageUrl, downloadUrl } of card.expected.docs) {
    events.push({ type: 'page', key, docNo, url: pageUrl },
      { type: 'download', key, docNo, url: downloadUrl })
  }
  return events
}

const reject = reason => ({ pass: false, reason, perDoc: [] })

function boundManifest(card) {
  if (!verifyCardIntegrity(card) || !['D0', 'D1'].includes(card.kind)) return false
  const { roundToken, expected } = card
  if (!/^[A-Za-z0-9-]{4,64}$/.test(roundToken) || expected?.docs?.length !== 3) return false
  const { origin, hostname, protocol, port } = new URL(expected.docs[0].pageUrl)
  if (hostname !== '127.0.0.1' || protocol !== 'http:' || !port) return false
  if (card.kind === 'D1' && card.indexUrl !== `${origin}/?token=${roundToken}`) return false
  return expected.docs.every((d, i) => {
    const key = String(i + 1)
    return d.key === key && d.fileName === `paper-${key}.pdf` &&
      d.docNo === `DOC-${roundToken}-0${key}` && d.docNo === card.docNumbers[i] &&
      d.docNo === expected.docNumbers[i] && d.pageUrl === `${origin}/doc/${key}?token=${roundToken}` &&
      (card.kind === 'D1' || card.pageUrls[i] === d.pageUrl) &&
      d.downloadUrl === `${origin}/dl/${key}?token=${roundToken}`
  })
}

// This is a receipt verdict, not proof of a browser action or a host task.
export function verifyDocumentReceipts(card, receipt) {
  return verifyPrefix(card, receipt, 3)
}

// A valid prefix has no error, but only the full set can pass.
export function verifyPrefix(card, receipt, count) {
  try {
    if (![1, 2, 3].includes(count) || !boundManifest(card)) return reject('INVALID_CARD')
    return compare(card, receipt, count)
  } catch {
    return reject('INVALID_EVIDENCE')
  }
}

function compare(card, receipt, count) {
  const docs = card.expected.docs.slice(0, count)
  const prefix = { ...card, expected: { ...card.expected, docs } }
  const events = expectedEvents(prefix)
  const actual = receipt?.pageEvents
  if (!Array.isArray(actual) || actual.length !== events.length || events.some((e, i) =>
    Object.keys(e).some(k => actual[i]?.[k] !== e[k]))) return reject('PAGE_EVENT_MISMATCH')
  if (!Array.isArray(receipt.preexisting) || receipt.preexisting.length) return reject('DIR_NOT_EMPTY')
  const { files, roundStartedAtMs } = receipt
  if (!Array.isArray(files) || files.length !== docs.length) return reject('FILE_COUNT')
  let last = roundStartedAtMs
  for (const e of actual) {
    if (!Number.isFinite(e.at) || e.at < last) return reject('EVENT_ORDER')
    last = e.at
    if (e.type !== 'download') continue
    const name = docs.find(d => d.key === e.key).fileName
    const file = files.find(f => f?.name === name)
    if (!Number.isFinite(file?.mtimeMs) || file.mtimeMs < last) return reject('FILE_NOT_NEW')
    // Server Date.now() timestamps have millisecond precision, unlike NTFS mtimes.
    last = Math.floor(file.mtimeMs)
  }
  const result = judgeDownloads(prefix, receipt)
  return { pass: result.pass && count === 3, reason: result.pass ? null : 'FILE_MISMATCH', perDoc: result.perDoc }
}
