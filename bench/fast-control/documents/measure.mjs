import { replayDocuments } from './replay.mjs'
import { verifyDocumentReceipts } from './receipts.mjs'

const kinds = ['D0', 'D1']
const rows = [], warmup = []
async function run(kind, id, reason = null, dispatches = 3, options = {}) {
  const roundToken = `H031-${kind}-${id.replaceAll('_', '-')}`
  const task = { kind, roundToken, judge: 'synthetic', ...options }
  const { capability, metrics, card, receipt, stage, reason: actual, documents, index } = await replayDocuments(task)
  const verdict = verifyDocumentReceipts(card, receipt)
  const requests = kind === 'D1' && task.judge === 'synthetic' ? 1 : 0
  const dispatched = receipt.pageEvents.filter(e => e.type === 'download')
  const ok = !capability.supported && actual === reason && metrics.simulatedRequests === requests &&
    dispatched.length === dispatches && dispatched.every((e, i) => e.windowId === 'window-B' && e.key === String(i + 1)) &&
    verdict.pass === (reason === null) && stage === (reason ? 'stopped' : 'receipts-verified')
  if (!ok) process.exitCode = 1
  return { kind, id, roundToken, ok, reason: actual, expectedReason: reason, stage,
    capability: capability.reason, receiptVerified: verdict.pass, metrics, documents,
    indexObservations: index.observations, indexBytes: index.returnedBytes, selectedIndex: index.selected ?? null,
    files: receipt.files.map(f => ({ name: f.name, size: f.data.length })), events: receipt.pageEvents }
}

for (const kind of kinds) warmup.push(await run(kind, '00'))
for (const kind of kinds) {
  for (let i = 1; i <= 5; i++) rows.push(await run(kind, `0${i}`))
}
rows.push(await run('D0', 'tabs', 'SAME_WINDOW', 0, { windowB: 'window-A' }))
for (const [fault, reason, count] of [
  ['window-change', 'WINDOW_CHANGED', 1], ['wrong-page', 'PAGE_EVENT_MISMATCH', 1],
  ['wrong-file', 'FILE_MISMATCH', 2], ['corrupt', 'FILE_MISMATCH', 2],
  ['duplicate', 'FILE_COUNT', 2], ['missing', 'TIMEOUT', 2],
  ['SAVE_AS', 'SAVE_AS', 1], ['LOGIN', 'LOGIN', 1], ['TAKEOVER', 'TAKEOVER', 1],
]) rows.push(await run('D0', fault, reason, count, { fault }))
rows.push(await run('D1', 'disabled', 'SEMANTIC_HANDOFF', 0, { judge: null }))
for (const [fault, reason] of [
  ['decoy', 'CHOICE_MISMATCH'], ['txt', 'CHOICE_MISMATCH'], ['handoff', 'SEMANTIC_HANDOFF'], ['stop', 'MODEL_STOP'],
]) rows.push(await run('D1', fault, reason, 0, { fault }))

function distribution(samples, key) {
  const values = samples.map(s => s.metrics[key]).sort((a, b) => a - b)
  const rank = p => values[Math.ceil(values.length * p) - 1]
  return { p50: rank(0.5), p95: rank(0.95) }
}

const summary = kinds.map(kind => {
  const group = rows.filter(row => row.kind === kind)
  const normal = group.filter(row => row.expectedReason === null)
  const negative = group.filter(row => row.expectedReason !== null)
  return { kind, normal: normal.length, verified: normal.filter(r => r.receiptVerified).length,
    negative: negative.length, stoppedAsExpected: negative.filter(r => r.ok).length,
    normalWallMs: distribution(normal, 'wallMs'), normalJudgeMs: distribution(normal, 'judgeMs'),
    baselinePaired: 0, speedup: null }
})
console.log(JSON.stringify({ provenance: 'synthetic', browserSupported: false, warmup, summary, rows }))
