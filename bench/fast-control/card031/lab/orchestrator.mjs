import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync, existsSync, realpathSync, rmSync, rmdirSync } from 'node:fs'
import { join, win32, resolve } from 'node:path'
import { judgeReceipt } from '../receipt.mjs'
import { preflightLocal, stageBundle } from './bundle.mjs'
import { createTaskPlan, validateBatchId, assertHostEntryRel, VERIFICATION_SCOPE } from './plan.mjs'
import { createVmTransport, mapToReadOnlyShare } from './transport.mjs'

const AUTHORIZED_SEQUENCE = Object.freeze(['clear:S', 'clear:P', 'delayed:P', 'delayed:S'])

function writeExclusive(filePath, data) {
  assert.ok(!existsSync(filePath), 'refuse overwrite: ' + filePath)
  writeFileSync(filePath, data, { flag: 'wx', encoding: 'utf8' })
}

// Keep diagnostic categories, never the arbitrary stream text or a stack with its contents.
function streamInfo(text) {
  if (typeof text !== 'string') return null
  const codes = text.match(/\b(?:ENOENT|EACCES|EPERM|EINVAL|ENOMEM|ERR_MODULE_NOT_FOUND|ERR_ASSERTION|ETIMEDOUT|SyntaxError|TypeError|ReferenceError)\b/g) ?? []
  return { chars: text.length, codes: [...new Set(codes)] }
}

function transportInfo(res, ev, receiptError) {
  return {
    code: res.outerCode, errors: res.runnerErrors, receiptError,
    guestStdout: streamInfo(ev.stdoutTail), guestStderr: streamInfo(ev.stderrTail),
    controllerStdout: streamInfo(res.stdoutTail), controllerStderr: streamInfo(res.stderrTail),
  }
}

function checkReceipt(task, bundle, ev) {
  const lab = ev.labReceipt, host = ev.hostResult
  const { taskId, scenario, side, revision, batchId } = task
  assert.ok(lab && host, 'MISSING_REPORT')
  assert.equal(ev.taskId, taskId, 'TASK_MISMATCH')
  assert.ok(lab.ok && host.ok && lab.outerTimedOut === false && lab.cleanup.verified, 'GUEST_REJECTED')
  assert.equal(lab.timings.hostExitCode, 0)
  assert.equal(host.batchId, batchId)
  assert.equal(lab.batchId, batchId)
  assert.deepEqual(lab.report, host.report)
  const { report } = host, { launch } = lab
  assert.equal(report.verificationScope, VERIFICATION_SCOPE, 'WRONG_VERIFICATION_SCOPE')
  assert.ok(report.verified === true && report.cleanup.verified === true)
  assert.equal(lab.pins.files.archive, bundle.sourceArchive)
  assert.equal(lab.pins.files.target, bundle.targetSha256)
  assert.equal(lab.pins.files.asar, bundle.appAsarSha256)
  assert.deepEqual([report.taskId, report.scenario, report.side, report.revision], [taskId, scenario, side, revision])
  for (const k of ['taskId', 'scenario', 'pid', 'start', 'windowId']) assert.equal(report.target[k], launch[k])
  assert.match(launch.start, /^[1-9][0-9]*$/)
  assert.deepEqual(report.calls.map(c => c.name), ['cua_run_code', side === 'P' ? 'cua_fast_form' : 'cua_run_code'])
  const events = ev.eventsText.trim().split(/\r?\n/).map(line => JSON.parse(line))
  assert.deepEqual(events, report.events, 'EVENT_COPY_MISMATCH')
  const verdict = judgeReceipt({ ...launch, taskId, scenario, appHandle: report.target.appHandle, events, observations: report.observations })
  assert.equal(verdict.verified, true, verdict.reason ?? 'JUDGE_REJECTED')
}

// Never let a refusal in local teardown replace the task verdict or trigger a retry.
function cleanStage({ batchId, bundleDir }, workDir, removeBundle = rmSync) {
  let stage = 'check-work-dir'
  try {
    assert.equal(realpathSync(workDir), resolve(workDir))
    stage = 'check-bundle'
    if (existsSync(bundleDir)) {
      assert.equal(realpathSync(bundleDir), bundleDir)
      stage = 'remove-bundle'
      removeBundle(bundleDir, { recursive: true })
    }
    stage = 'remove-work-dir'
    rmdirSync(workDir)
    stage = 'verify-absent'
    assert.ok(!existsSync(workDir))
    return { batchId, removed: true }
  } catch (error) {
    const known = ['EPERM', 'EACCES', 'EBUSY', 'ENOTEMPTY', 'ENOENT', 'ERR_ASSERTION']
    const code = error?.code, syscall = error?.syscall
    const failure = { batchId, removed: false, stage, reason: known.includes(code) ? code : 'LOCAL_CLEANUP_FAILED' }
    if (['realpath', 'lstat', 'stat', 'scandir', 'unlink', 'rm', 'rmdir'].includes(syscall)) failure.syscall = syscall
    return failure
  }
}

// The entry point fixes the scope. Neither CLI flags nor plan input can expand a single run.
export function runBatch(opts, overrides = {}) {
  return runPlan(opts, overrides, false)
}

export function runStockOnce(opts, overrides = {}) {
  return runPlan(opts, overrides, true)
}

// Reject locally before creating anything or contacting the VM. Only own a previously absent staging path.
async function runPlan(rawOpts, overrides, stockOnce) {
  const { revision, runtimeDir, mainRepo, workDir, evidenceDir } = rawOpts
  const batchId = validateBatchId(stockOnce ? rawOpts.batchId : rawOpts.batchId ?? 'c031-batch-1')
  const hostEntryRel = assertHostEntryRel(rawOpts.hostEntryRel)
  const preflight = overrides.preflightLocal ?? preflightLocal
  preflight({ runtimeDir, revision })
  const stage = overrides.stageBundle ?? stageBundle
  const transport = overrides.transport ?? createVmTransport({ mainRepo })
  const bundleDir = resolve(workDir, 'bundle')
  const shareBundleDir = mapToReadOnlyShare(mainRepo, bundleDir)
  assert.ok(!existsSync(evidenceDir) && !existsSync(workDir), 'use new evidence and work directories')
  mkdirSync(evidenceDir, {recursive:true})
  mkdirSync(workDir, {recursive:true})
  assert.equal(realpathSync(workDir), resolve(workDir))
  const context = {revision,batchId,hostEntryRel,transport,shareBundleDir,bundleDir,evidenceDir}
  let report
  const errors = []
  try {
    const summary = stage({destDir:bundleDir, runtimeDir, revision})
    assert.equal(summary.revision, revision)
    writeExclusive(join(evidenceDir,'inputs.json'), JSON.stringify(summary,null,2))
    report = await runSerial(context, summary, stockOnce)
  } catch (err) {
    errors.push(err)
  }
  const localCleanup = cleanStage(context, workDir, overrides.removeBundle)
  try {
    writeExclusive(join(evidenceDir, 'local-cleanup.json'), JSON.stringify(localCleanup))
  } catch (error) { errors.push(error) }
  try {
    if (report) {
      report.localCleanup = localCleanup
      report.ok = report.ok && localCleanup.removed && !errors.length
      writeExclusive(join(evidenceDir, 'batch-summary.json'), JSON.stringify(report, null, 2) + '\n')
    } else {
      const reason = errors[0]?.code ?? errors[0]?.name ?? 'RUN_FAILED'
      writeExclusive(join(evidenceDir, 'stopped.json'), JSON.stringify({ batchId, revision, reason, localCleanup }))
    }
  } catch (error) { errors.push(error) }
  if (errors.length > 1) throw new AggregateError(errors, 'RUN_AND_REPORT_FAILED')
  if (errors.length) throw errors[0]
  return report
}

async function runSerial({revision,batchId,hostEntryRel,transport,shareBundleDir,bundleDir,evidenceDir}, summary, stockOnce) {
  // 2. Read-only VM preflight (mapping writeAccess=FALSE, vmrun list, guest COMPUTERNAME/LOCALAPPDATA).
  const vm = await transport.preflightVm()
  assert.equal(vm.machine, 'DSH-CUA-WIN11')
  const guestBaseDir = win32.join(vm.localAppData, 'card031-lab-' + batchId)
  const full = createTaskPlan({ batchId, revision, guestBaseDir, hostEntryRel })
  const tasks = stockOnce ? full.slice(0, 1) : full
  const expectedSequence = stockOnce ? ['clear:S'] : [...AUTHORIZED_SEQUENCE]
  assert.deepEqual(tasks.map(t => t.scenario + ':' + t.side), expectedSequence)
  const scope = stockOnce ? { mode: 'stock-once' } : {}

  // plan.json written into host bundle dir (reachable from guest via read-only share).
  const plan = { batchId, revision, ...scope,
    tasks: tasks.map(({ index, taskId, scenario, side }) => ({ index, taskId, scenario, side })) }
  writeExclusive(join(bundleDir, 'plan.json'), JSON.stringify(plan, null, 2) + '\n')

  const rows = []
  let stoppedAtIndex = null
  for (const task of tasks) {
    const taskEvDir = join(evidenceDir, task.taskId)
    mkdirSync(taskEvDir, { recursive: true })
    let res
    try {
      res = await transport.runGuestTask({ taskIndex: task.index + 1, shareBundleDir, guestBaseDir, stockOnce })
    } catch (error) {
      res = { outerCode: null, runnerErrors: ['TRANSPORT_FAILURE'], stderrTail: error?.code }
    }
    const ev = res.evidence ?? {}, cl = res.cleanup ?? {}
    let receiptError = null
    try { checkReceipt(task, summary, ev) } catch (error) {
      const code = String(error.message).split('\n', 1)[0]
      receiptError = error instanceof SyntaxError ? 'INVALID_EVENTS_JSON' :
        error.code === 'ERR_ASSERTION' && /^[A-Z][A-Z0-9_]{1,63}$/.test(code) ? code : 'INVALID_RECEIPT'
    }
    const receiptOk = receiptError === null
    const hostResultOk = ev.hostResult?.ok === true
    const remaining = Array.isArray(cl.remaining) ? cl.remaining : ['UNKNOWN_REMAINING']
    const cleanupOk = cl.taskId === task.taskId && cl.batchId === batchId && cl.cleaned === true &&
      remaining.length === 0 && cl.dailyUntouched === true && cl.baseCleaned === true
    const taskOk = receiptOk && hostResultOk && cleanupOk && res.outerCode === 0 && cl.guestExitCode === 0 && !res.runnerErrors.length
    writeExclusive(join(taskEvDir, 'transport.json'), JSON.stringify(transportInfo(res, ev, receiptError), null, 2))
    writeExclusive(join(taskEvDir, 'lab-receipt.json'), JSON.stringify(ev.labReceipt ?? null, null, 2) + '\n')
    writeExclusive(join(taskEvDir, 'host-result.json'), JSON.stringify(ev.hostResult ?? null, null, 2) + '\n')
    writeExclusive(join(taskEvDir, 'events.jsonl'), ev.eventsText ?? '')
    writeExclusive(join(taskEvDir, 'guest-cleanup.json'), JSON.stringify(cl, null, 2) + '\n')
    const row = {
      index: task.index, taskId: task.taskId, scenario: task.scenario, side: task.side,
      verificationScope: VERIFICATION_SCOPE,
      ok: taskOk, receiptOk, hostResultOk, cleanupOk,
      outerTimedOut: ev.labReceipt?.outerTimedOut ?? null,
      hostExitCode: ev.labReceipt?.timings?.hostExitCode ?? null,
      elapsedMs: ev.labReceipt?.report?.elapsedMs ?? null,
      guestDurationMs: cl.guestDurationMs ?? null,
      parentDurations: ev.labReceipt?.timings?.durations ?? null,
      cleanup: { cleaned: cl.cleaned ?? null, remainingCount: remaining.length, dailyUntouched: cl.dailyUntouched ?? null, baseCleaned: cl.baseCleaned ?? null },
    }
    writeExclusive(join(taskEvDir, 'summary.json'), JSON.stringify(row, null, 2) + '\n')
    rows.push(row)
    // First failure stops the batch immediately; never retry and never run later tasks.
    if (!taskOk) { stoppedAtIndex = task.index; break }
  }
  return {
    ok: rows.length === tasks.length && rows.every(r => r.ok), schema: 'card031-lab-batch/1', batchId, revision, ...scope,
    verificationScope: VERIFICATION_SCOPE,
    sourceArchive: summary.sourceArchive, targetSha256: summary.targetSha256, appAsarSha256: summary.appAsarSha256,
    guestBaseDir, shareBundleDir, bundleDir, evidenceDir,
    expectedSequence, completedCount: rows.length,
    stoppedEarly: rows.length < tasks.length, stoppedAtIndex,
    notRun: tasks.slice(rows.length).map(t => t.taskId),
    rows,
    note: 'Transport and cleanup verification only. Task-level end-to-end031 metrics and batchId accounting belong to lead/session.',
  }
}
