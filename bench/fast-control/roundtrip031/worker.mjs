import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createLocalRunner, SCENARIO_KINDS } from './cases.mjs'

// Same-input single-factor measurement worker. Plain node, synthetic bridge/CUA, zero model calls.
// The count and timing workers never share a module cache or instrumentation.
const args = Object.fromEntries(process.argv.slice(2).reduce((acc, cur, i, a) => {
  if (cur.startsWith('--')) acc.push([cur.slice(2), a[i + 1]])
  return acc
}, []))
const formsBefore = resolve(args['forms-before'])
const formsAfter = resolve(args['forms-after'])
const pairs = Number(args.pairs || 40)
const warmup = Number(args.warmup || 10)
assert.ok(Number.isSafeInteger(pairs) && pairs > 0 && Number.isSafeInteger(warmup) && warmup >= 0)
const timing = args.mode === 'timing'
const { captionCounter = {}, captionHook } = timing ? {} : await import('./counter.mjs')

const hashFile = p => createHash('sha256').update(readFileSync(p)).digest('hex')
const hashes = {
  beforeSafety: hashFile(join(formsBefore, 'safety.mjs')), afterSafety: hashFile(join(formsAfter, 'safety.mjs')),
  beforeTask: hashFile(join(formsBefore, 'task.mjs')), afterTask: hashFile(join(formsAfter, 'task.mjs')),
}

const { createFormRunner: runBefore } = await import(pathToFileURL(join(formsBefore, 'task.mjs')).href)
const { createFormRunner: runAfter } = await import(pathToFileURL(join(formsAfter, 'task.mjs')).href)
captionHook?.deregister()

function runTrial(createFormRunner, kind, seq) {
  const { s, run } = createLocalRunner(createFormRunner, kind, seq)
  captionCounter.captionKeyCalls = 0
  captionCounter.normChars = 0
  const t0 = performance.now()
  return run().then(result => {
    const wallMs = performance.now() - t0
    return {
      captionKeyCalls: captionCounter.captionKeyCalls,
      normChars: captionCounter.normChars, wallMs,
      outcome: result.outcome, reason: result.reason, observations: result.observations,
      writes: result.writes, verifiedSteps: result.verifiedSteps, modelCalls: result.modelCalls,
      guardDisarmed: result.guardDisarmed, confirmation: result.confirmation,
      bridge: { ...s.counts, events: s.events.length },
      fields: { ...s.values }, confirmations: [...s.confirmations], receipt: s.receipt,
    }
  })
}

const kinds = SCENARIO_KINDS
const results = Object.fromEntries(kinds.map(k => [k, { pairs: [] }]))
let seq = 0
for (let w = 0; w < warmup; w++) {
  for (const kind of kinds) {
    seq++
    await runTrial(runBefore, kind, seq)
    await runTrial(runAfter, kind, seq)
  }
}
for (let p = 0; p < pairs; p++) {
  for (const kind of kinds) {
    const order = p % 2 === 0 ? [['before', runBefore], ['after', runAfter]] : [['after', runAfter], ['before', runBefore]]
    const row = { id: ++seq }
    for (const [side, fn] of order) row[side] = await runTrial(fn, kind, seq)
    results[kind].pairs.push(row)
  }
}

if (timing) {
  process.stdout.write(JSON.stringify({ hashes, results }))
} else {
  const mean = arr => arr.reduce((a, b) => a + b, 0) / arr.length
  const summary = {}
  for (const kind of kinds) {
    const ps = results[kind].pairs
    summary[kind] = {
      before: {
        captionKeyCalls: mean(ps.map(r => r.before.captionKeyCalls)),
        normChars: mean(ps.map(r => r.before.normChars)),
        sample: ps[0].before,
      },
      after: {
        captionKeyCalls: mean(ps.map(r => r.after.captionKeyCalls)),
        normChars: mean(ps.map(r => r.after.normChars)),
        sample: ps[0].after,
      },
      raw: ps,
      countsIdenticalAcrossAllPairs: ps.every(r => {
        const a = { ...r.before }, b = { ...r.after }
        for (const k of ['captionKeyCalls', 'normChars', 'wallMs']) { delete a[k]; delete b[k] }
        return JSON.stringify(a) === JSON.stringify(b)
      }),
    }
  }

  console.log(JSON.stringify({
    node: process.version, platform: process.platform, arch: process.arch,
    formsBefore, formsAfter, pairs, warmup,
    scope: 'offline synthetic safeFormContext + task runner (196-node form); exact captionKey work counts and non-work parity, not real-desktop whole-task speedup',
    hashes,
    summary,
  }))
}
