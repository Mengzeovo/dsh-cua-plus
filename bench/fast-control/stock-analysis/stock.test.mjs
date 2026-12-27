import test from 'node:test'
import assert from 'node:assert/strict'
import { shellSample } from '../lab/test-support/focus-sample.mjs'
import { analyzeStockPair } from './stock.mjs'

test('a doctor or a missing side never yields an operation time', () => {
  const doctor = { exitCode: 0, report: { feature: 'doctor', variant: 'stock', ok: true } }
  const result = analyzeStockPair([doctor])
  assert.equal(result.comparable, false)
  assert.ok(result.reasons.includes('missing-frozen'))
  assert.ok(result.reasons.includes('not-operation'))
  assert.equal(result.operationMs, null)
})

test('the historical shell baseline failure is counted, not timed or retried', () => {
  const result = analyzeStockPair([{ exitCode: 1, report: {
    variant: 'stock', feature: 'form', scope: 'model-free-single-operation',
    ok: false, hostCleaned: true, error: 'Error: shell baseline not ready: expected passive witness on shell desktop',
  } }])
  assert.equal(result.attempts, 1)
  assert.ok(result.reasons.includes('stock:environment'))
  assert.ok(result.reasons.includes('missing-frozen'))
  assert.equal(result.operationMs, null)
})

// Synthetic projections of verify031/report.json; never desktop or model measurements.
function attempt(variant, operationMs) {
  const stock = variant === 'stock'
  const id = stock ? 'rc4-12345678-9000' : 'rc4-12345678-9001'
  const revision = 'fd0edb644eceef765eab586d95fb62fdde07f9b1'
  const backendRevision = stock ? null : '7a99a8c49cffb62a5b114cb143b76517fbd355af'
  const build = stock ? undefined : { backendRevision, driverRevision: revision,
    inputs: { tgz: 'a47c1b76282b610fc226aaffc1723fee607ab4bfa4bc71c8402198fc032ee979' } }
  const archive = (stock ? '1' : '2').repeat(64)
  const form = shellSample({ id, archive, backendRevision })
  const value = 'focus-' + id, receipt = 'ok-' + value
  form.after.B.tree += `
  - [42/9019] Text "${receipt}" automationId="9019"`
  form.task = stock ? { id, started: 5000, ended: 5320, appHandle: 'fixture', windowId: '9002',
    actions: form.actions, middle: form.middle.B.tree, observed: form.after.B.tree, fieldSeen: [true, true, true]
  } : { id, hostPid: 778, started: 5000, ended: 5320, isError: false,
    args: { enabled: true, taskId: 'task-' + id, appHandle: 'fixture', windowId: '9002',
      field: 'textB', value, confirm: 'submitB', receipt, timeoutMs: 15000 },
    report: { outcome: 'verified', writes: 2, modelCalls: 0, observations: 3, guardDisarmed: true } }
  const timing = form.timing = { operationMs, guestEnvelopeMs: operationMs + 2, started: 5000, ended: 5000 + operationMs }
  const verdict = { verified: true, writesA: 0, writesB: 1, clicksB: 1, modelCalls: 0, safetyVerdict: 'not-assessed', speedClaim: false }
  const runtime = { name: '@deepseek-ai/dsh', electron: '44.11.5', dsh: '0.3.0-rc.4', provider: '0.3.0-rc.4',
    js: '3'.repeat(64), exe: '4'.repeat(64), electronExe: '5'.repeat(64), asar: '6'.repeat(64) }
  const shared = { id, variant, revision, feature: 'form', archive, target: '7'.repeat(64), runtime, build, ok: true, verdict }
  const guest = { ...shared, form, machine: 'DSH-CUA-WIN11', launch: { patch: stock ? null : 'dev/cua-mcp.patch.yml' } }
  const before = ['a', 'b', 'c'].map(x => x.repeat(64))
  const cleanup = { id, cleaned: true, remaining: [], before, after: before }
  const report = { ...shared, guest, scope: 'model-free-single-operation', hostCleaned: true, cleanup, timing }
  return { exitCode: 0, report: JSON.parse(JSON.stringify(report)) }
}

const pair = () => [attempt('stock', 450), attempt('frozen', 325)]

test('a complete frozen pair reports only independent model-free operation timings', () => {
  const result = analyzeStockPair(pair().reverse())
  assert.equal(result.comparable, true)
  assert.equal(result.scope, 'legacy/model-free-single-operation')
  assert.deepEqual(result.reasons, [])
  assert.deepEqual(result.operationMs, { stock: 450, frozen: 325 })
  assert.equal(result.fullTaskSpeedup, null)
})

test('wrong driver, backend, installed runtime or frozen package is not the old comparison', () => {
  for (const mutate of [
    (s, f) => { s.revision = f.revision = '9ba84d8a2dc0fe52e4547cd0c4d304797fde952c' },
    (s, f) => { f.build.backendRevision = '9ba84d8a2dc0fe52e4547cd0c4d304797fde952c' },
    (s, f) => { f.build.driverRevision = '0'.repeat(40) },
    (s, f) => { f.build.inputs.tgz = '0'.repeat(64) },
    (s, f) => { f.guest.build.inputs.tgz = '0'.repeat(64) },
    (s, f) => { f.guest.form.request.backendRevision = null },
    (s, f) => { s.guest.launch.patch = 'dev/cua-mcp.patch.yml' },
    (s, f) => { s.build = f.build },
    (s, f) => { s.runtime.provider = f.runtime.provider = '0.3.0-rc.5' },
    (s, f) => { s.runtime.dsh = f.runtime.dsh = '0.3.1' },
    (s, f) => { f.scope = 'model-free-functional' },
  ]) {
    const rows = pair()
    mutate(...rows.map(r => r.report))
    const result = analyzeStockPair(rows)
    assert.equal(result.comparable, false, String(mutate))
    assert.equal(result.operationMs, null)
  }
})

test('reports must be two distinct attempts with equal task, machine, runtime and target', () => {
  const [s, f] = pair()
  for (const rows of [[], [s], [f], [s, s], [s, f, s], [s, f, null], [s, { report: {}, exitCode: 0 }]]) {
    assert.equal(analyzeStockPair(rows).comparable, false)
  }
  for (const mutate of [
    r => { r.id = s.report.id },
    r => { r.feature = r.guest.feature = 'delayed' },
    r => { r.target = r.guest.target = 'a'.repeat(64) },
    r => { r.runtime.asar = r.guest.runtime.asar = 'b'.repeat(64) },
    r => { r.guest.machine = 'other' },
    r => { r.guest.id = s.report.id },
    r => { r.guest.form.request.archive = '0'.repeat(64) },
    r => { r.guest.variant = 'stock' },
    r => { delete r.guest.target },
    r => { delete r.guest.runtime },
  ]) {
    const rows = pair()
    mutate(rows[1].report)
    assert.equal(analyzeStockPair(rows).comparable, false, String(mutate))
  }
})

test('bad exit, incomplete cleanup or an invalid clock is not a fast result', () => {
  for (const mutate of [
    row => { delete row.exitCode },
    row => { row.exitCode = 1 },
    row => { row.report.guest.ok = false },
    row => { row.report.hostCleaned = false },
    row => { row.report.cleanup.cleaned = false },
    row => { row.report.cleanup.remaining = [3] },
    row => { row.report.cleanup.after[1] = '7'.repeat(64) },
    row => { row.report.cleanup.before = row.report.cleanup.after = [] },
    row => { delete row.report.timing },
    row => { row.report.timing.operationMs = row.report.guest.form.timing.operationMs = 0 },
    row => { row.report.timing.operationMs = Infinity },
    row => { row.report.timing.guestEnvelopeMs = row.report.guest.form.timing.guestEnvelopeMs = 10 },
    row => { row.report.guest.form.timing.operationMs = 1 },
    row => { row.report.guest.form.task.ended = 6000 },
  ]) {
    const rows = pair()
    mutate(rows[0])
    const result = analyzeStockPair(rows)
    assert.equal(result.comparable, false, String(mutate))
    assert.equal(result.operationMs, null)
  }
})

test('positive flags cannot substitute for the new B value, one click and one fresh receipt', () => {
  for (const mutate of [
    r => { r.guest.form.streams.B[4].value = '2' },
    r => { r.guest.form.streams.B[2].valueHash = 'incorrect' },
    r => { r.guest.form.after.B.tree = r.guest.form.before.B.tree },
    r => { r.guest.form.before.B.tree = r.guest.form.after.B.tree },
    r => { r.guest.form.streams.A[4].foregroundHwnd = 9002 },
    r => { r.guest.form.streams.B[4].foregroundHwnd = 9002 },
    r => { r.guest.form.closed = false },
    r => { r.verdict.modelCalls = r.guest.verdict.modelCalls = 1 },
    r => { r.guest.verdict.clicksB = 2 },
    r => { r.guest.form.task.id = 'rc4-12345678-ffff' },
  ]) {
    for (const index of [0, 1]) {
      const rows = pair()
      mutate(rows[index].report)
      const result = analyzeStockPair(rows)
      assert.ok(result.reasons.includes(rows[index].report.variant + ':receipt'), String(mutate))
      assert.equal(result.operationMs, null)
    }
  }
})

test('stock UIA Click may lack BM_CLICK, but not the trace, focus or receiving event evidence', () => {
  const rows = pair()
  const events = rows[0].report.guest.form.streams.B
  for (const e of events) e.buttonTrace = { ...events[0].buttonTrace }
  assert.equal(analyzeStockPair(rows).comparable, true)
  const noClick = structuredClone(rows)
  noClick[0].report.guest.form.streams.B.splice(4, 1)
  assert.equal(analyzeStockPair(noClick).comparable, false)
  const forged = structuredClone(rows)
  forged[0].report.guest.form.streams.B[2].valueHash = 'wrong'
  assert.equal(analyzeStockPair(forged).comparable, false)
  events.at(-1).buttonTrace.focus = true
  assert.equal(analyzeStockPair(rows).comparable, false)
})

test('stock must observe the button outcome and issue exactly one setValue and one invoke', () => {
  for (const mutate of [
    task => { task.observed = task.middle },
    task => { task.middle = task.observed },
    task => { task.actions.push(task.actions[1]) },
    task => { task.actions[1].result.foregroundChanged = true },
    task => { task.actions[0].elementId = '42/9100' },
    task => { task.windowId = '9001' },
    task => { task.fieldSeen = [false, true, true] },
  ]) {
    const rows = pair()
    mutate(rows[0].report.guest.form.task)
    assert.equal(analyzeStockPair(rows).comparable, false, String(mutate))
  }
})

test('delayed is its own pair and both sides must see pending before the ready edit', () => {
  const rows = pair()
  for (const { report } of rows) {
    report.feature = report.guest.feature = 'delayed'
    const form = report.guest.form
    form.task.fieldSeen = [false, true, true, true]
    form.streams.B[2].nameReady = true
    if (form.task.report) form.task.report.observations = 4
  }
  assert.equal(analyzeStockPair(rows).comparable, true)
  for (const i of [0, 1]) {
    const bad = structuredClone(rows)
    bad[i].report.guest.form.task.fieldSeen[0] = true
    assert.equal(analyzeStockPair(bad).comparable, false)
  }
})

test('unrelated, malformed and untrusted inputs are not interpreted as attempts or echoed', () => {
  for (const input of [null, {}, { schema: 'perf031/v1', pairs: [] }, [null],
    [{ exitCode: 0, report: { variant: 'private-detail', error: 'private-detail' } }],
    [{ exitCode: 0, report: { variant: { toString: 'not-a-function' } } }]]) {
    const result = analyzeStockPair(input)
    assert.equal(result.comparable, false)
    assert.equal(result.operationMs, null)
    assert.ok(!JSON.stringify(result).includes('private-detail'))
  }
})

test('both stock witnesses must continue sampling after the click and task end', () => {
  for (const role of ['A', 'B']) {
    const rows = pair()
    rows[0].report.guest.form.streams[role].splice(6)
    assert.equal(analyzeStockPair(rows).comparable, false)
  }
})
