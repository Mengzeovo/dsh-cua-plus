import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { captionCounter, captionHook } from '../roundtrip031/counter.mjs'
import { checkReceipt, trials } from '../accept031/receipt.mjs'
import { createLocalRunner, SCENARIO_KINDS } from '../roundtrip031/cases.mjs'
import { BASE_REV, exportBaseline } from '../roundtrip031/measure.mjs'
import { windowFixture } from './window.mjs'

const { createFormRunner } = await import('../../../fast-control/forms/task.mjs')

async function sampleRun(createFormRunner, kind, seq) {
  const { s, run } = createLocalRunner(createFormRunner, kind, seq)
  captionCounter.captionKeyCalls = 0
  captionCounter.normChars = 0
  const result = await run()
  return {
    captionKeyCalls: captionCounter.captionKeyCalls, normChars: captionCounter.normChars,
    outcome: result.outcome, reason: result.reason, observations: result.observations,
    writes: result.writes, verifiedSteps: result.verifiedSteps, modelCalls: result.modelCalls,
    guardDisarmed: result.guardDisarmed, confirmation: result.confirmation,
    bridge: s.counts, fields: { ...s.values }, confirmations: [...s.confirmations], receipt: s.receipt,
  }
}

function nonWork(r) {
  const copy = { ...r }
  delete copy.captionKeyCalls
  delete copy.normChars
  return copy
}

const expectedByKind = {
  'dense-3': { outcome: 'verified', reason: 'OK', writes: 4, observations: 6, confirmations: ['确认'], receipt: 'OK-031' },
  'dense-1': { outcome: 'verified', reason: 'OK', writes: 2, observations: 4, confirmations: ['确认'], receipt: 'OK-031' },
  'ambiguous-normalized': { outcome: 'handoff', reason: 'AMBIGUOUS_CONTROL', setValue: 0, invoke: 0 },
  'guard-stopped-after-write': { outcome: 'unknown', reason: 'GUARD_STOPPED', setValue: 1, invoke: 0, confirmations: [] },
  'version-label': { outcome: 'handoff', reason: 'UNSAFE_VIEW', setValue: 0, invoke: 0, confirmations: [] },
  'unsafe-label': { outcome: 'handoff', reason: 'UNSAFE_VIEW', setValue: 0, invoke: 0, confirmations: [] },
}

function assertExpected(r, kind) {
  const e = expectedByKind[kind]
  assert.equal(r.outcome, e.outcome, kind + ' outcome')
  assert.equal(r.reason, e.reason, kind + ' reason')
  if (e.writes !== undefined) assert.equal(r.writes, e.writes, kind + ' writes')
  if (e.observations !== undefined) assert.equal(r.observations, e.observations, kind + ' observations')
  if (e.setValue !== undefined) assert.equal(r.bridge.setValue, e.setValue, kind + ' setValue bridge calls')
  if (e.invoke !== undefined) assert.equal(r.bridge.invoke, e.invoke, kind + ' invoke bridge calls')
  if (e.confirmations) assert.deepEqual(r.confirmations, e.confirmations, kind + ' receiver confirmations')
  if (e.receipt !== undefined) assert.equal(r.receipt, e.receipt, kind + ' receiver receipt')
}

// Candidate gate: must cut exact captionKey work on the same input AND preserve every non-work outcome and bridge count.
function passesCandidateGate(before, after) {
  return after.captionKeyCalls < before.captionKeyCalls && after.normChars < before.normChars &&
    JSON.stringify(nonWork(before)) === JSON.stringify(nonWork(after))
}

async function runHostWorker() {
  const { openHost, hostVersion } = await import('./harness.mjs')
  const { installFastForm } = await import('../../../fast-control/forms/plugin.mjs')
  const host = await openHost(true)
  const { root, agent, registry, tool, bindCua, events, ToolStep } = host
  let current, tracing = false
  const resultNames = []
  root.on('tools/result', call => { if (tracing) resultNames.push(call.name) })
  const bridgeProxy = Object.fromEntries(['arm', 'status', 'cancel', 'disarm'].map(name => [name, args => current.bridge[name](args)]))
  installFastForm(root, bridgeProxy, bindCua)
  registry.register(tool('cua', args => current.receive(args)))
  const summaries = []
  const localTrials = trials('rt031host')
  try {
    const runOne = async (label, trial, scenarioName, wrap, check) => {
      const args = structuredClone(trial.request.args)
      args.taskId = 'rt031' + label.replace(/[^a-zA-Z0-9]/g, '')
      current = windowFixture({ ...trial.request, args, scenario: scenarioName })
      wrap?.(current)
      resultNames.length = 0
      tracing = true
      let batch
      try {
        batch = await root.tools.execute({ agent, toolStep: ToolStep.capture(root.tools, agent), signal: current.controller.signal,
          calls: [{ id: label, name: 'cua_fast_form', arguments: JSON.stringify(args) }] })
      } finally { tracing = false }
      const { result } = batch.results[0]
      assert.equal(result.isError, false, label + ' host tool isError')
      const value = result.value
      const sample = current.sample
      check(value, sample, args)
      const counts = { cua: resultNames.filter(n => n === 'cua').length, cua_run_code: resultNames.filter(n => n === 'cua_run_code').length,
        cua_fast_form: resultNames.filter(n => n === 'cua_fast_form').length }
      // A stopped lease rejects the proposed read in policy, before it reaches the receiver.
      const refused = value.reason === 'GUARD_STOPPED' ? 1 : 0
      assert.equal(counts.cua, sample.calls.length + refused, label + ' every SDK result accounted for')
      const writes = sample.calls.filter(c => c.method === 'setValue').length
      assert.equal(counts.cua_run_code, counts.cua - writes, label + ' each edit uses the same program for its read attempt')
      assert.ok(sample.bridge.disarm >= 1 || sample.bridge.arm === 0, label + ' armed guards are disarmed')
      summaries.push({ label, hostVersion, outcome: value.outcome, reason: value.reason, modelCalls: value.modelCalls,
        cuaMethods: sample.calls.map(c => c.method), resultCounts: counts, bridge: sample.bridge })
    }
    const normal = localTrials.find(x => x.request.scenario === 'normal' && x.branches === 0)
    const dup = localTrials.find(x => x.request.scenario === 'duplicate-field')
    const unauth = localTrials.find(x => x.request.scenario === 'unauthorized-label')
    await runOne('normal-local-3field', normal, 'normal', undefined, (v, s, a) => {
      assert.equal(v.outcome, 'verified')
      assert.equal(v.reason, 'OK')
      assert.equal(v.modelCalls, 0)
      checkReceipt({ ...normal, request: { ...normal.request, args: a }, receipt: a.receipt }, s.received)
    })
    await runOne('duplicate-field-denied-before-write', dup, 'duplicate-field', undefined, (v, s, a) => {
      assert.equal(v.outcome, 'handoff')
      assert.equal(v.reason, 'AMBIGUOUS_CONTROL')
      checkReceipt({ ...dup, request: { ...dup.request, args: a }, receipt: a.receipt }, s.received)
    })
    await runOne('unauthorized-label-denied-before-arm', unauth, 'unauthorized-label', undefined, (v, s, a) => {
      assert.equal(v.outcome, 'handoff')
      assert.equal(v.reason, 'UNSAFE_VIEW')
      assert.equal(s.bridge.arm, 0)
      checkReceipt({ ...unauth, request: { ...unauth.request, args: a }, receipt: a.receipt }, s.received)
    })
    await runOne('version-edit-name-blocked-by-version-key', normal, 'normal', win => {
      const receive = win.receive
      win.receive = req => {
        const out = receive(req)
        if (req.method === 'getState') out.tree = out.tree.replace('  - [42/25]', '  - [42/98] Edit valueWritable=true "v2" = ""\n  - [42/25]')
        return out
      }
    }, (v, s) => {
      assert.equal(v.outcome, 'handoff')
      assert.equal(v.reason, 'UNSAFE_VIEW')
      assert.equal(s.received.writes.length, 0)
      assert.equal(s.bridge.arm, 0)
    })
    await runOne('guard-stopped-after-first-write-blocks-confirm-and-disarms', normal, 'normal', win => {
      const status = win.bridge.status
      win.bridge.status = args => {
        const s = status(args)
        return win.sample.received.writes.length === 1 ? { ...s, active: false, stopped: true } : s
      }
    }, (v, s) => {
      assert.equal(v.outcome, 'unknown')
      assert.equal(v.reason, 'GUARD_STOPPED')
      assert.deepEqual(s.calls.map(c => c.method), ['getState', 'getState', 'setValue'])
      assert.equal(s.received.writes.length, 1)
      assert.equal(s.received.confirmations.length, 0)
      assert.equal(v.guardDisarmed, true)
    })
    assert.doesNotMatch(JSON.stringify([events, summaries]), /PRIVATE_TREE/)
  } finally {
    await host.close()
  }
  console.log('ROUNDTRIP031_HOST_JSON ' + JSON.stringify(summaries))
}

if (process.argv.includes('--host-worker')) await runHostWorker()
else {
  test('candidate vs pristine BASE bff7c33: red/green count self-proof and identical guard/write/receipt behavior', async t => {
    const exported = exportBaseline(BASE_REV)
    t.after(exported.cleanup)
    const { createFormRunner: baseRunner } = await import(pathToFileURL(join(exported.formsDir, 'task.mjs')).href)
    assert.notEqual(baseRunner, createFormRunner, 'baseline module must come from an independent checkout')
    const table = []
    let seq = 0
    for (const kind of SCENARIO_KINDS) {
      const b = await sampleRun(baseRunner, kind, ++seq)
      const bRepeat = await sampleRun(baseRunner, kind, ++seq)
      const a = await sampleRun(createFormRunner, kind, ++seq)
      const aRepeat = await sampleRun(createFormRunner, kind, ++seq)
      assert.equal(b.captionKeyCalls, bRepeat.captionKeyCalls, kind + ' baseline count determinism')
      assert.equal(a.captionKeyCalls, aRepeat.captionKeyCalls, kind + ' candidate count determinism')
      assertExpected(a, kind)
      assertExpected(b, kind)
      assert.equal(passesCandidateGate(b, a), true, kind + ' candidate must reduce captionKey work with identical non-work behavior')
      assert.equal(passesCandidateGate(b, b), false, kind + ' unchanged implementation must fail the gate (non-vacuous red)')
      table.push({ kind, beforeCaptionKey: b.captionKeyCalls, afterCaptionKey: a.captionKeyCalls, beforeNormChars: b.normChars, afterNormChars: a.normChars,
        reductionPct: Number(((1 - a.captionKeyCalls / b.captionKeyCalls) * 100).toFixed(2)), bridgeStatusBefore: b.bridge.status, bridgeStatusAfter: a.bridge.status, outcome: a.outcome, reason: a.reason })
    }
    console.log('ROUNDTRIP031_REDGREEN ' + JSON.stringify(table))
  })

  test('fail-able regression: removing version.test(nameKey) or unsafe.test(nameKey) is caught by negative scenarios', async t => {
    const exported = exportBaseline(BASE_REV)
    t.after(exported.cleanup)
    const safetyPath = join(exported.formsDir, 'safety.mjs')
    const good = readFileSync(new URL('../../../fast-control/forms/safety.mjs', import.meta.url), 'utf8')

    const versionMutant = good.replace('if (n.hasPrompt || version.test(nameKey)) return false', 'if (n.hasPrompt || false) return false')
    assert.notEqual(versionMutant, good, 'version mutant anchor must apply')
    writeFileSync(safetyPath, versionMutant)
    const { createFormRunner: vmRunner } = await import(pathToFileURL(join(exported.formsDir, 'task.mjs')).href)
    const vRun = await createLocalRunner(vmRunner, 'version-label', 9001).run()
    assert.notDeepEqual([vRun.outcome, vRun.reason], ['handoff', 'UNSAFE_VIEW'], 'mutant must expose that version-label scenario fails without version.test')

    const second = exportBaseline(BASE_REV)
    t.after(second.cleanup)
    writeFileSync(join(second.formsDir, 'safety.mjs'), good.replace('if (unsafe.test(nameKey) ||', 'if (false ||'))
    const { createFormRunner: umRunner } = await import(pathToFileURL(join(second.formsDir, 'task.mjs')).href)
    const uRun = await createLocalRunner(umRunner, 'unsafe-label', 9002).run()
    assert.notDeepEqual([uRun.outcome, uRun.reason], ['handoff', 'UNSAFE_VIEW'], 'mutant must expose that unsafe-label scenario fails without unsafe.test')

    for (const kind of ['version-label', 'unsafe-label']) {
      const r = await sampleRun(createFormRunner, kind, 9003)
      assertExpected(r, kind)
    }
  })

  test('offline registered dedicated host trace on current installed DSH: positive and negative guard paths', {
    skip: (!(process.env.DSH_NODE_EXECUTABLE || process.env.DSH_ELECTRON_EXECUTABLE) || !process.env.DSH_INSTALL_DIR)
      ? 'DSH installation anchors unavailable' : false,
  }, () => {
    const electron = process.env.DSH_NODE_EXECUTABLE || process.env.DSH_ELECTRON_EXECUTABLE
    const run = spawnSync(electron, ['--expose-internals', fileURLToPath(import.meta.url), '--host-worker'], {
      windowsHide: true, timeout: 60000, encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    })
    assert.equal(run.status, 0, [run.error, run.stderr, run.stdout].join('\n'))
    const line = run.stdout.split(/\r?\n/).find(l => l.startsWith('ROUNDTRIP031_HOST_JSON '))
    assert.ok(line, 'missing host summary JSON: ' + run.stdout.slice(-500))
    const summaries = JSON.parse(line.slice('ROUNDTRIP031_HOST_JSON '.length))
    assert.equal(summaries.length, 5)
    console.log('host trace hostVersion=' + summaries[0].hostVersion + ' cases=' + summaries.map(s => s.label + ':' + s.outcome + '/' + s.reason).join(', '))
  })
}
