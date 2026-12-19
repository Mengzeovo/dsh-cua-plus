import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { plan, regularCommand, revisions } from './plan.mjs'
import { payload, plusExe, plusPatch } from '../host/plus.mjs'
import { checkDesktop, version } from '../host/guard.mjs'
import { extract, inventory } from './suite.mjs'
import { identify } from './identity.mjs'
import { probeMetrics } from './probes.mjs'
import { paired } from './analysis.mjs'

function events(test) {
  return test.stdout.trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line))
}

const token = () => 'rc4-' + randomUUID().slice(0, 13)
const slot = ({ baseline, round, variant, mode, backendRevision }, batch, id) =>
  ({ batch, id, baseline, round, variant, mode, backendRevision })

// Generate and preserve BEFORE execution. No implicit 'latest' or scan of prior runs.
export function prepare(driverRevision, frozen) {
  assert.match(driverRevision, /^[a-f0-9]{40}$/)
  const batch = randomUUID()
  return { driverRevision, frozen, batch, issued: new Date().toISOString(),
    slots: plan(frozen).map(job => slot(job, batch, token())) }
}

function checkLog(test, log, count) {
  assert.equal(test.exit, 0)
  assert.ok(log.filter(e => e.kind === 'suite').every(e => e.status === 'pass'))
  const totals = log.filter(e => e.kind === 'test:summary' && !e.data.file)
  assert.equal(totals.length, 1, 'missing or duplicate final test summary')
  const { counts, success } = totals[0].data
  assert.equal(success, true)
  assert.equal(counts.tests, count)
  assert.equal(counts.passed, count)
  for (const name of ['failed', 'skipped', 'todo', 'cancelled']) assert.equal(counts[name], 0)
}

// 05 is never launched here. A separate reviewer must admit the exact bytes of a same-run lab receipt.
function restricted(r, slot, digest) {
  if (!digest) return { leaves: [], rows: [] }
  assert.match(digest, /^[a-f0-9]{64}$/)
  assert.equal(createHash('sha256').update(r.restricted05).digest('hex'), digest)
  const proof = JSON.parse(r.restricted05)
  assert.deepEqual(proof.slot, slot)
  assert.equal(proof.archive, r.archive)
  assert.deepEqual(proof.controls, r.guest.controls)
  assert.deepEqual(proof.runtime, r.runtime)
  assert.ok(proof.approval && proof.cleaned === true && proof.ok === true)
  const log = events(proof.test)
  checkLog(proof.test, log, 3)
  const leaves = log.filter(e => e.kind === 'test')
  assert.equal(leaves.length, 3)
  assert.ok(leaves.every(t => t.file === '05-user-active.test.mjs'))
  return { leaves, rows: proof.rows }
}

// Full measurements from the separately sealed build, not hashes learned from run 1.
export function checkArtifacts(batch) {
  assert.ok(batch.artifacts, 'missing sealed artifacts')
  const { A, V, B } = batch.artifacts
  const hash = /^[0-9a-f]{64}$/
  assert.equal(A.dsh, version)
  assert.equal(A.provider, version)
  for (const field of ['electronExe', 'asar', 'exe', 'js']) assert.match(A[field], hash)
  for (const [build, revision] of [[V, revisions.V], [B, batch.frozen]]) {
    assert.equal(build.backendRevision, revision)
    assert.equal(build.driverRevision, batch.driverRevision)
    assert.deepEqual(Object.keys(build.files).sort(), [...payload].sort())
    for (const path of ['package.json', 'package-lock.json', 'scripts/build.mjs', plusPatch]) assert.match(build.inputs[path], hash)
    for (const digest of [...Object.values(build.inputs), ...Object.values(build.files)]) assert.match(digest, hash)
    assert.equal(build.exe, build.files[plusExe])
    assert.equal(build.js, build.files['lib/windows.js'])
    assert.equal(build.patch, build.files[plusPatch])
    assert.equal(build.patch, build.inputs[plusPatch])
  }
  assert.notEqual(B.exe, V.exe)
}

export function checkArtifactRun(batch, variant, report) {
  checkArtifacts(batch)
  assert.deepEqual(report.runtime, batch.artifacts.A, 'runtime differs from seal')
  if (variant !== 'A') assert.deepEqual(report.build, batch.artifacts[variant], 'build differs from seal')
}

export function review(batch, reports, admitted05 = new Map()) {
  const jobs = plan(batch.frozen)
  const ids = batch.slots.map(s => s.id)
  assert.equal(new Set(ids).size, jobs.length)
  assert.deepEqual(batch.slots, jobs.map((job, i) => slot(job, batch.batch, ids[i])))
  assert.equal(new Set(reports.map(r => r.id)).size, reports.length, 'duplicate receipt')
  assert.ok(reports.every(r => ids.includes(r.id)), 'unexpected receipt')
  let end = Date.parse(batch.issued), conditions
  const builds = new Map()
  const runs = batch.slots.map(s => {
    const r = reports.find(r => r.id === s.id)
    const run = { ...s, audit: inventory([]) }
    try {
      assert.ok(r, 'missing receipt')
      const log = events(r.guest.test)
      run.audit = inventory(log.filter(e => e.kind === 'test'))
      checkLog(r.guest.test, log, 20)
      assert.deepEqual(r.guest.test.args, regularCommand())
      assert.deepEqual(r.guest.slot, s)
      assert.ok(Date.parse(r.started) >= end, 'out of order or stale')
      end = Date.parse(r.finished)
      run.identity = identify(r, { ...s, driverRevision: batch.driverRevision })
      if (s.mode === 'formal') checkArtifactRun(batch, s.variant, r)
      const { environment, controls, rows, probes } = r.guest
      assert.ok(environment.edge && environment.scalePercent > 0 && environment.display.length)
      for (const field of ['windows', 'processes', 'timeoutMs', 'warmup']) {
        assert.ok(Number.isSafeInteger(controls[field]) && controls[field] > 0, field)
      }
      assert.match(controls.dataHash, /^[a-f0-9]{64}$/)
      assert.equal(controls.diagnostics, false)
      const current = { environment, controls, runtime: r.runtime }
      conditions ??= current
      assert.deepEqual(current, conditions, 'load, runtime or policy changed')
      const build = r.build ?? r.runtime
      if (builds.has(s.variant)) assert.deepEqual(build, builds.get(s.variant), 'build changed')
      builds.set(s.variant, build)
      assert.deepEqual(run.audit.invalid, [])
      assert.equal(run.audit.passed.length, 20)
      assert.ok(run.audit.missing.every(id => id.startsWith('05-')), 'regular suite incomplete')
      const external = restricted(r, s, admitted05.get(s.id))
      const allRows = rows.concat(external.rows)
      for (const row of allRows) {
        const at = Date.parse(row.at)
        assert.ok(at >= Date.parse(r.started) && at <= end, 'stale metric row')
        assert.equal(row.variant, s.variant)
        assert.equal(row.env, 'vm')
        assert.equal(row.dsh, run.identity.dsh)
        assert.equal(row.patch, run.identity.patch)
        assert.deepEqual(row.helpers, [run.identity.path])
        checkDesktop(row.desktop)
      }
      run.metrics = { ...extract(allRows, { regular: !external.leaves.length }), ...probeMetrics(probes) }
      run.audit = inventory([...log.filter(e => e.kind === 'test'), ...external.leaves])
      assert.deepEqual(run.audit.invalid, [])
      run.coldStartMs = probes.coldStartMs
      run.changedFrames = probes.frames.filter(f => !f.empty)
      run.effects = allRows.filter(row => row.caseId.startsWith('04-')).flatMap(row =>
        row.rows.filter(t => t.effective).map(t => `${row.caseId}:${t.op}`)).sort()
    } catch (e) { run.error = e.message }
    run.missing05 = run.audit.missing.filter(id => id.startsWith('05-'))
    return run
  })
  const result = { runs, comparisons: {}, complete: false }
  if (runs.some(r => r.error)) return result
  try {
    assert.notEqual(builds.get('B').exe, builds.get('V').exe, 'indistinguishable native builds')
    result.comparisons = paired(runs)
    result.review = Object.keys(result.comparisons).filter(key => {
      const value = result.comparisons[key]
      return value.reversal || value['B/V'].review
    })
    result.complete = jobs[0].mode === 'formal' && !result.review.length && runs.every(r => r.audit.passed.length === 23)
  } catch (e) { result.error = e.message }
  return result
}

if (import.meta.main) console.log(JSON.stringify(prepare(...process.argv.slice(2)), null, 2))

// Single step for the serial lab owner. Never starts a process or grants desktop access.
export function next(batch, reports, admitted05) {
  assert.deepEqual(reports.map(r => r.id), batch.slots.slice(0, reports.length).map(s => s.id), 'wrong run order')
  if (batch.frozen !== undefined) checkArtifacts(batch)
  const result = review(batch, reports, admitted05)
  for (const run of result.runs.slice(0, reports.length)) assert.ok(!run.error, `stop: ${run.id} ${run.error}`)
  const slot = batch.slots[reports.length]
  if (!slot) return null
  return { slot, source: slot.variant === 'A' ? 'builtin' : slot.backendRevision, args: regularCommand() }
}
