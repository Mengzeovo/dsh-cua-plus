import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { closeSync, fstatSync, lstatSync, mkdtempSync, openSync, readSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { startDocSite } from '../baseline/fixtures.mjs'
import { makeTaskCard } from '../baseline/tasks.mjs'
import { verifyPrefix } from './receipts.mjs'

function sameObject(a, b) {
  return b && a.dev === b.dev && a.ino === b.ino
}

// Read only the fixed-name manifest entries and cap every read at the expected size.
function readDocument(dir, { fileName: name, size }) {
  const path = join(dir, name)
  const before = lstatSync(path, { bigint: true })
  if (!before.isFile() || before.nlink !== 1n || before.size > size) throw new Error('Invalid fixture file')
  const fd = openSync(path, 'r')
  try {
    const opened = fstatSync(fd, { bigint: true })
    if (!sameObject(before, opened) || opened.nlink !== 1n) throw new Error('Invalid fixture file')
    const buffer = Buffer.alloc(size + 1)
    const data = buffer.subarray(0, readSync(fd, buffer))
    return { name, data, mtimeMs: Number(opened.mtimeNs) / 1e6 }
  } finally {
    closeSync(fd)
  }
}

// Passive lab fixture only. No caller path, navigation, click, or HTTP client.
export async function startDocumentRound(options = {}) {
  const { kind, roundToken = randomUUID(), faultMode = null, signal, timeoutMs = 15000, ...extra } = options
  if (Object.keys(extra).length) throw new Error('INVALID_DOCUMENT_TASK')
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000) throw new Error('INVALID_TIMEOUT')
  if (!['D0', 'D1'].includes(kind)) throw new Error('INVALID_DOCUMENT_TASK')
  const site = await startDocSite({ roundToken, faultMode })
  let downloadDir
  try {
    downloadDir = mkdtempSync(join(import.meta.dirname, '.round-'))
    const card = makeTaskCard(kind, { roundToken, downloadDir, expectedDocs: site.targetDocs,
      docNumbers: site.docNumbers, indexUrl: site.indexUrl, pageUrls: site.targetDocs.map(d => d.pageUrl) })
    return observe(site, card, signal, timeoutMs)
  } catch (error) {
    await site.close()
    if (downloadDir) rmSync(downloadDir, { recursive: true })
    throw error
  }
}

function observe(site, card, signal, timeoutMs) {
  const deadline = performance.now() + timeoutMs
  const lifetime = new AbortController()
  const cancelled = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal
  let busy = false
  const { downloadDir, expected: { docs } } = card
  const original = lstatSync(downloadDir, { bigint: true })
  function intact() {
    const actual = lstatSync(downloadDir, { bigint: true, throwIfNoEntry: false })
    return sameObject(original, actual) && actual.isDirectory()
  }
  const roundStartedAtMs = Date.now()
  const preexisting = readdirSync(downloadDir)
  let verifiedReceipt = null
  const documents = docs.map(({ docNo }, i) => ({
    position: i + 1, docNo, status: 'not-started', observations: 0, returnedBytes: 0,
  }))
  let index = 0, closed = false, pendingFile = null
  let stage = 'awaiting-page', reason = null
  const report = () => structuredClone({ stage, reason, documents })
  function stop(code) {
    if (documents[index]?.status === 'observing') {
      const unexpected = site.events.slice(index * 2).some(e => e.type === 'download')
      documents[index].status = unexpected ? 'unknown' : 'not-dispatched'
    }
    stage = 'stopped'
    reason = code
    return report()
  }

  function interruption() {
    if (cancelled.aborted) {
      const reasons = ['TAKEOVER', 'SAVE_AS', 'LOGIN', 'REVOKED', 'MODAL', 'WINDOW_CHANGED', 'CLOSED']
      return reasons.includes(cancelled.reason) ? cancelled.reason : 'CANCELLED'
    }
    return performance.now() >= deadline ? 'TIMEOUT' : null
  }

  async function check(download) {
    if (reason || index === 3) return report()
    if (busy || stage !== (download ? 'page-observed' : 'awaiting-page')) return stop('OUT_OF_ORDER')
    const current = documents[index]
    current.status = download ? 'unknown' : 'observing'
    busy = true
    try {
      while (!reason) {
        const abort = interruption()
        if (abort) return stop(abort)
        const result = sample(current, download)
        if (result) return result
        await delay(25, undefined, { signal: cancelled })
      }
      return report()
    } catch {
      return stop(reason ?? interruption() ?? 'UNSAFE_OR_UNREADABLE_FILE')
    } finally {
      busy = false
    }
  }

  function sample(current, download) {
    const doc = docs[index]
    if (!intact()) return stop('DIRECTORY_CHANGED')
    current.observations++
    const expected = index * 2 + (download ? 2 : 1)
    const e = site.events[expected - 1]
    current.returnedBytes += Buffer.byteLength(JSON.stringify(e ?? null))
    if (site.events.length > expected) return stop('PAGE_EVENT_MISMATCH')
    if (!e) return null
    if (card.kind === 'D1') {
      current.status = 'not-started'
      if (e.type !== 'index' || e.url !== card.indexUrl) return stop('PAGE_EVENT_MISMATCH')
      return stop('SEMANTIC_HANDOFF')
    }
    if (!download) {
      if (e.type !== 'page' || e.docNo !== doc.docNo ||
          e.url !== doc.pageUrl || e.key !== doc.key) return stop('PAGE_EVENT_MISMATCH')
      if (readdirSync(downloadDir).length !== index) return stop('DIR_NOT_EMPTY')
      stage = 'page-observed'
      return report()
    }
    if (e.type !== 'download' || e.url !== doc.downloadUrl) return stop('PAGE_EVENT_MISMATCH')
    const names = readdirSync(downloadDir)
    if (!names.includes(doc.fileName)) return pendingFile ? stop('FILE_CHANGED') : null
    if (names.length !== index + 1) return stop('FILE_COUNT')
    const files = docs.slice(0, index + 1).map(d => readDocument(downloadDir, d))
    for (const file of files) current.returnedBytes += file.data.length
    const result = verifyPrefix(card, { files, pageEvents: site.events, roundStartedAtMs, preexisting }, index + 1)
    if (result.reason) return stop(result.reason)
    const file = result.perDoc[index].chosenFile
    if (!pendingFile) {
      pendingFile = file
      return null
    }
    if (pendingFile.mtimeMs !== file.mtimeMs) return stop('FILE_CHANGED')
    pendingFile = null
    current.status = 'verified'
    current.file = file
    verifiedReceipt = {
      roundStartedAtMs, preexisting, pageEvents: site.events.slice(),
      files: files.map(({ data, ...meta }) => ({ ...meta, data: data.toString('base64') })),
    }
    stage = ++index === 3 ? 'receipts-verified' : 'awaiting-page'
    return report()
  }

  return {
    card: structuredClone(card),
    receipt: () => structuredClone(verifiedReceipt),
    observePage: () => check(false),
    observeDownload: () => check(true),
    async close() {
      if (closed) return
      closed = true
      lifetime.abort('CLOSED')
      await site.close()
      if (!intact()) throw new Error('DIRECTORY_CHANGED')
      rmSync(downloadDir, { recursive: true })
    },
  }
}
