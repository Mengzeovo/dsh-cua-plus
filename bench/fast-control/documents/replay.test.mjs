import assert from 'node:assert/strict'
import test from 'node:test'
import { verifyDocumentReceipts } from './receipts.mjs'
import { replayDocuments } from './replay.mjs'

test('D0: only B receives three distinct PDF downloads verified by the independent receipt', async () => {
  const run = await replayDocuments({ kind: 'D0', roundToken: 'paper031' })
  assert.equal(run.capability.reason, 'BROWSER_BACKGROUND_UNSUPPORTED')
  assert.equal(run.stage, 'receipts-verified')
  const verdict = verifyDocumentReceipts(run.card, run.receipt)
  assert.equal(verdict.pass, true, verdict.reason)
  assert.deepEqual(verdict.perDoc.map(d => d.docNo), ['DOC-paper031-01', 'DOC-paper031-02', 'DOC-paper031-03'])
  assert.deepEqual(run.receipt.pageEvents.map(e => e.windowId), Array(6).fill('window-B'))
  assert.deepEqual(run.documents.map(d => d.status), ['verified', 'verified', 'verified'])
  assert.equal(run.metrics.dispatches, 3)
  assert.equal(run.metrics.simulatedRequests, 0)
})

test('D0/D1: a tab or unknown window cannot receive even a synthetic dispatch', async () => {
  for (const kind of ['D0', 'D1']) {
    for (const [windowB, reason] of [['window-A', 'SAME_WINDOW'], ['', 'WINDOW_IDENTITY_UNKNOWN']]) {
      const run = await replayDocuments({ kind, roundToken: 'tabs031', windowB })
      assert.equal(run.reason, reason)
      assert.equal(run.receipt.pageEvents.length, 0)
      assert.equal(run.metrics.dispatches, 0)
      assert.equal(run.metrics.simulatedRequests, 0)
    }
  }
})

test('D1: a mixed index with similar numbers and TXT returns to the caller without a judgement', async () => {
  const run = await replayDocuments({ kind: 'D1', roundToken: 'mix031' })
  assert.equal(run.reason, 'SEMANTIC_HANDOFF')
  assert.equal(run.metrics.simulatedRequests, 0)
  assert.deepEqual(run.receipt.pageEvents.map(e => e.type), ['index'])
  assert.deepEqual(run.receipt.files, [])
  assert.deepEqual(run.documents.map(d => d.status), Array(3).fill('not-started'))
  assert.equal(run.index.observations, 1)
  assert.ok(run.index.returnedBytes > 0)
  assert.deepEqual(run.index.candidates.map(c => c.label).sort(), [
    'DOC-mix031-02 PDF', 'DOC-mix031-02 TXT', 'DOC-mix031-02B PDF', 'DOC-mix031-02B TXT',
  ])
})

test('D0: a redirected or changed second page stops before sending anything to A or a decoy', async () => {
  for (const [fault, reason] of [['window-change', 'WINDOW_CHANGED'], ['wrong-page', 'PAGE_EVENT_MISMATCH']]) {
    const run = await replayDocuments({ kind: 'D0', roundToken: 'swap031', fault })
    assert.equal(run.reason, reason)
    assert.deepEqual(run.documents.map(d => d.status), ['verified', 'not-dispatched', 'not-started'])
    assert.deepEqual(run.receipt.pageEvents.filter(e => e.type === 'download').map(e => e.windowId), ['window-B'])
    assert.equal(run.receipt.files.length, 1)
  }
})

test('D1: one locked offline judgement selects the exact PDF regardless of shuffled link position', async () => {
  const positions = new Set()
  for (const roundToken of ['trial031-a', 'trial031-b', 'trial031-c', 'trial031-d', 'trial031-e']) {
    const run = await replayDocuments({ kind: 'D1', roundToken, judge: 'synthetic' })
    assert.equal(run.stage, 'receipts-verified', run.reason)
    assert.equal(verifyDocumentReceipts(run.card, run.receipt).pass, true)
    assert.equal(run.capability.supported, false)
    assert.equal(run.metrics.simulatedRequests, 1)
    assert.equal(run.metrics.sessions, 1)
    assert.ok(run.metrics.requestBytes > 0 && run.metrics.responseBytes > 0)
    assert.ok(run.metrics.judgeMs > 0 && run.metrics.wallMs >= run.metrics.judgeMs)
    assert.equal(run.index.candidates[run.index.selected].label, `DOC-${roundToken}-02 PDF`)
    positions.add(run.index.selected)
  }
  assert.ok(positions.size > 1)
})

test('D1: a valid candidate ID for the near-match or TXT never authorizes dispatch', async () => {
  for (const fault of ['decoy', 'txt']) {
    const run = await replayDocuments({ kind: 'D1', roundToken: 'look031', judge: 'synthetic', fault })
    assert.equal(run.reason, 'CHOICE_MISMATCH')
    assert.equal(run.metrics.simulatedRequests, 1)
    assert.deepEqual(run.receipt.pageEvents.map(e => e.type), ['index'])
    assert.equal(run.metrics.dispatches, 0)
    assert.equal(verifyDocumentReceipts(run.card, run.receipt).pass, false)
  }
})

test('D1: handoff or stop is terminal even with a permitted session, without retries', async () => {
  for (const [fault, code] of [['handoff', 'SEMANTIC_HANDOFF'], ['stop', 'MODEL_STOP']]) {
    const run = await replayDocuments({ kind: 'D1', roundToken: 'stop031', judge: 'synthetic', fault })
    assert.equal(run.reason, code)
    assert.equal(run.metrics.simulatedRequests, 1)
    assert.equal(run.metrics.dispatches, 0)
    assert.equal(run.receipt.files.length, 0)
  }
})

test('D0 and D1: a bad second file or missing receipt never triggers a third attempt', async () => {
  for (const kind of ['D0', 'D1']) {
    for (const [fault, reason] of [['wrong-file', 'FILE_MISMATCH'], ['corrupt', 'FILE_MISMATCH'],
      ['duplicate', 'FILE_COUNT'], ['missing', 'TIMEOUT']]) {
      const run = await replayDocuments({ kind, roundToken: 'bad031', judge: 'synthetic', fault })
      assert.equal(run.reason, reason, fault)
      assert.deepEqual(run.documents.map(d => d.status), ['verified', 'unknown', 'not-started'])
      assert.equal(run.documents[0].file.name, 'paper-1.pdf')
      assert.deepEqual(run.receipt.pageEvents.filter(e => e.type === 'download').map(e => e.key), ['1', '2'])
      assert.equal(run.metrics.dispatches, 2)
      assert.equal(run.metrics.simulatedRequests, kind === 'D0' ? 0 : 1)
      assert.equal(verifyDocumentReceipts(run.card, run.receipt).pass, false)
    }
  }
})

test('D0: unsupported modal, login and takeover stop at the last verified file', async () => {
  for (const reason of ['SAVE_AS', 'LOGIN', 'TAKEOVER']) {
    const run = await replayDocuments({ kind: 'D0', roundToken: 'mode031', fault: reason })
    assert.equal(run.reason, reason)
    assert.equal(run.metrics.dispatches, 1)
    assert.deepEqual(run.documents.map(d => d.status), ['verified', 'not-dispatched', 'not-started'])
    assert.equal(run.documents[2].observations, 0)
  }
})

test('D0/D1: observation byte accounting is separate from simulated wire and unmeasured timings', async () => {
  for (const kind of ['D0', 'D1']) {
    const run = await replayDocuments({ kind, roundToken: 'size031', judge: 'synthetic' })
    const { metrics, documents, index, receipt } = run
    assert.equal(metrics.observations, kind === 'D0' ? 6 : 7)
    const eventBytes = receipt.pageEvents.filter(e => e.type !== 'index')
      .reduce((sum, e) => sum + Buffer.byteLength(JSON.stringify(e)), 0)
    const pdfBytes = receipt.files.reduce((sum, f) => sum + f.data.length, 0)
    assert.equal(metrics.returnedBytes, eventBytes + pdfBytes + index.returnedBytes)
    assert.equal(documents.every(d => d.observations === 2 && d.returnedBytes > d.file.size), true)
    assert.equal(metrics.executionMainRequests, 0)
    assert.equal(metrics.realModelWaitMs, null)
    assert.equal(metrics.fullTaskMs, null)
  }
})
