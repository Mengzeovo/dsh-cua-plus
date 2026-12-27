import { createHash } from 'node:crypto'
import { checkDocumentTask } from '../../../fast-control/documents/index.mjs'
import { makeTaskCard } from '../baseline/tasks.mjs'
import { makePdfBuffer } from '../baseline/pdf.mjs'
import { verifyPrefix } from './receipts.mjs'
import { openReplay } from '../model-route/kimi-replay.mjs'

const origin = 'http://127.0.0.1:49822' // inert URL strings for the baseline verifier
const bytes = value => Buffer.byteLength(JSON.stringify(value))
const pdf = (docNo, roundToken) => makePdfBuffer({ docNo, roundToken,
  body: `Simulated document ${docNo}, round ${roundToken}, format PDF` })

// Freeze expected content before any simulated observation or fault.
function taskCard(kind, roundToken) {
  const expectedDocs = [1, 2, 3].map(i => {
    const docNo = `DOC-${roundToken}-0${i}`
    const data = pdf(docNo, roundToken)
    return { key: String(i), docNo, fileName: `paper-${i}.pdf`,
      pageUrl: `${origin}/doc/${i}?token=${roundToken}`, downloadUrl: `${origin}/dl/${i}?token=${roundToken}`,
      size: data.length, sha256: createHash('sha256').update(data).digest('hex') }
  })
  return makeTaskCard(kind, { roundToken, expectedDocs, downloadDir: `synthetic-${roundToken}`,
    indexUrl: `${origin}/?token=${roundToken}`, pageUrls: expectedDocs.map(d => d.pageUrl),
    docNumbers: expectedDocs.map(d => d.docNo) })
}

// The synthetic index mirrors the six mixed target / B-suffix rows in baseline/fixtures.
function mixedIndex(roundToken) {
  return [1, 2, 3].flatMap(i => [String(i), `x${i}`].map(key => ({
    docNo: `DOC-${roundToken}-0${i}${key.startsWith('x') ? 'B' : ''}`,
    url: `${origin}/doc/${key}?token=${roundToken}`,
    order: createHash('sha256').update(roundToken + key).digest('hex'),
  }))).sort((a, b) => a.order.localeCompare(b.order)).flatMap(({ docNo, url }) =>
    ['PDF', 'TXT'].map(format => ({ label: `${docNo} ${format}`, url })))
}

// Only C’s in-process adapter sees the sanitized candidates. The responder uses the
// wire goal and labels, never manifest URLs, expected indices or internal identifiers.
async function choosePdf(subgoal, index, metrics, fault) {
  const start = performance.now()
  const probe = openReplay({ compactContext: true, respond({ payload }) {
    if (fault === 'handoff' || fault === 'stop') return { action: fault }
    const label = fault === 'decoy' ? payload.subgoal.replace(' PDF', 'B PDF') :
      fault === 'txt' ? payload.subgoal.replace(' PDF', ' TXT') : payload.subgoal
    const choice = payload.candidates.find(c => c.label === label)
    return { action: 'choose', candidateId: choice?.candidateId }
  } })
  try {
    const auth = probe.manager.authorizeTask(probe.task)
    if (!auth.ok) return auth.code
    const session = probe.manager.startTask({ ...probe.task, grant: auth.grant })
    const result = await session.judge({ subgoal, candidates: index.candidates })
    if (result.outcome !== 'proposal') return result.code
    if (result.proposal.kind === 'stop') return 'MODEL_STOP'
    if (result.proposal.kind !== 'choose' || !session.isAuthorized()) return 'SEMANTIC_HANDOFF'
    index.selected = result.proposal.candidateIndex
    if (index.candidates[index.selected]?.label !== subgoal) return 'CHOICE_MISMATCH'
    return null
  } finally {
    probe.close()
    metrics.judgeMs = performance.now() - start
    metrics.sessions = probe.sessions()
    metrics.simulatedRequests = probe.posts.length
    for (const post of probe.posts) {
      metrics.requestBytes += Buffer.byteLength(post.body)
      metrics.responseBytes += post.responseBytes
    }
    if (probe.fallback()) throw new Error('Unexpected model fallback')
  }
}

function receivedFiles(key, docNo, roundToken, mtimeMs, fault) {
  if (fault === 'missing') return [] // terminal sample: no file by the simulated deadline
  const data = pdf(fault === 'wrong-file' ? `${docNo}B` : docNo, roundToken)
  if (fault === 'corrupt') data[data.indexOf('Simulated document')] ^= 1 // same size and markers
  const file = { name: `paper-${key}.pdf`, data, mtimeMs }
  if (fault === 'duplicate') return [file, { ...file, name: `paper-${key} (1).pdf` }]
  return [file]
}

// Pure in-memory replay. Never invoke the browser, open a socket or write downloads.
export async function replayDocuments({ kind, roundToken, fault, judge, windowA = 'window-A', windowB = 'window-B' }) {
  const capability = checkDocumentTask({ kind, windowA, windowB })
  const card = taskCard(kind, roundToken)
  const receipt = { roundStartedAtMs: 100, preexisting: [], pageEvents: [], files: [] }
  const documents = card.docNumbers.map((docNo, i) => ({ docNo, ...capability.documents[i] }))
  const metrics = {
    dispatches: 0, executionMainRequests: 0, simulatedRequests: 0, sessions: 0,
    judgeMs: 0, requestBytes: 0, responseBytes: 0, pageWaitMs: 0,
    planningRequests: null, reportingRequests: null, realModelWaitMs: null, fullTaskMs: null,
  }
  const index = { observations: 0, returnedBytes: 0, candidates: [] }
  const start = performance.now()
  function finish(reason = null) {
    metrics.observations = documents.reduce((n, d) => n + d.observations, index.observations)
    metrics.returnedBytes = documents.reduce((n, d) => n + d.returnedBytes, index.returnedBytes)
    metrics.wallMs = performance.now() - start
    return { provenance: 'synthetic', capability, card, receipt, documents, index, metrics,
      stage: reason ? 'stopped' : 'receipts-verified', reason }
  }
  if (capability.reason !== 'BROWSER_BACKGROUND_UNSUPPORTED') return finish(capability.reason)
  let urls = card.pageUrls
  if (kind === 'D1') {
    const links = mixedIndex(roundToken)
    const event = { type: 'index', key: null, docNo: null, url: card.indexUrl, at: 100, windowId: windowB }
    receipt.pageEvents.push(event)
    index.observations++
    index.returnedBytes = bytes({ event, links })
    const options = links.filter(link => link.label.startsWith(card.docNumbers[1]))
    index.candidates = options.map(({ label }) => ({ role: 'Hyperlink', label }))
    if (judge !== 'synthetic') return finish('SEMANTIC_HANDOFF')
    const failure = await choosePdf(`${card.docNumbers[1]} PDF`, index, metrics, fault)
    if (failure) return finish(failure)
    urls = card.docNumbers.map((docNo, i) => i === 1 ? options[index.selected].url :
      links.find(link => link.label === `${docNo} PDF`).url)
  }
  for (const doc of documents) {
    const url = urls[doc.position - 1]
    const key = new URL(url).pathname.split('/').at(-1)
    const docNo = `DOC-${roundToken}-0${key}`
    const at = 100 + 10 * doc.position
    const page = { type: 'page', windowId: windowB, key, docNo, at, url }
    const error = doc.position === 2 ? fault : null
    if (error === 'window-change') page.windowId = windowA
    if (error === 'wrong-page') page.docNo += 'B'
    if (['SAVE_AS', 'LOGIN', 'TAKEOVER'].includes(error)) page.interruption = error
    receipt.pageEvents.push(page)
    doc.observations++
    doc.returnedBytes += bytes(page)
    doc.status = 'not-dispatched'
    if (page.windowId !== windowB) return finish('WINDOW_CHANGED')
    if (page.interruption) return finish(page.interruption)
    if (page.docNo !== doc.docNo || page.key !== String(doc.position)) return finish('PAGE_EVENT_MISMATCH')
    const download = { ...page, type: 'download', at: at + 3, url: `${origin}/dl/${key}?token=${roundToken}` }
    receipt.pageEvents.push(download)
    metrics.dispatches++
    doc.status = 'unknown'
    const files = receivedFiles(key, docNo, roundToken, at + 5, error)
    doc.observations++
    doc.returnedBytes += bytes(download) + files.reduce((sum, f) => sum + f.data.length, 0)
    if (!files.length) return finish('TIMEOUT')
    receipt.files.push(...files)
    const verdict = verifyPrefix(card, receipt, doc.position)
    if (verdict.reason) return finish(verdict.reason)
    doc.status = 'verified'
    doc.file = verdict.perDoc.at(-1).chosenFile
  }
  return finish()
}
