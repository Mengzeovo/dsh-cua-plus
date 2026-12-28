import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { join, win32 } from 'node:path'
import { pathToFileURL } from 'node:url'
import { preflightLocal, stageBundle } from './bundle.mjs'
import { createTaskPlan, validateBatchId, assertHostEntryRel } from './plan.mjs'
import { createVmTransport, mapToReadOnlyShare } from './transport.mjs'

export const AUTHORIZED_SEQUENCE = Object.freeze(['clear:S', 'clear:P', 'delayed:P', 'delayed:S'])

function writeExclusive(filePath, data) {
  assert.ok(!existsSync(filePath), 'refuse overwrite: ' + filePath)
  writeFileSync(filePath, data, { flag: 'wx', encoding: 'utf8' })
}

// Serial 4-task controller: preflightLocal (zero VM) -> bundle -> read-only VM preflight -> 4 serial runs, stop on first failure.
export async function runBatch(rawOpts, overrides = {}) {
  const { revision, runtimeDir, plusDir, mainRepo, workDir, evidenceDir } = rawOpts
  const batchId = validateBatchId(rawOpts.batchId ?? 'c031-batch-1')
  const hostEntryRel = assertHostEntryRel(rawOpts.hostEntryRel)
  assert.ok(typeof workDir === 'string' && workDir, 'workDir required')
  assert.ok(typeof evidenceDir === 'string' && evidenceDir, 'evidenceDir required')

  // 1. Local read-only preflight FIRST: wrong/missing runtimeDir or incomplete plusDir rejects with ZERO transport calls.
  const local = (overrides.preflightLocal ?? preflightLocal)({ runtimeDir, plusDir, revision })

  const transport = overrides.transport ?? createVmTransport({
    labDir: rawOpts.labDir, vmxPath: rawOpts.vmxPath, mainRepo, shareRoot: rawOpts.shareRoot,
    ...(overrides.spawnSyncImpl ? { spawnSyncImpl: overrides.spawnSyncImpl } : {}),
  })
  const stage = overrides.stageBundle ?? stageBundle
  const bundleDir = join(workDir, 'bundle')
  const summary = stage({ repo: mainRepo, destDir: bundleDir, runtimeDir, plusDir, revision, targetExe: rawOpts.targetExe })
  assert.equal(summary.revision, revision)

  // 2. Read-only VM preflight (mapping writeAccess=FALSE, vmrun list, guest COMPUTERNAME/LOCALAPPDATA).
  const vm = await transport.preflightVm()
  assert.equal(vm.machine, 'DSH-CUA-WIN11')
  const guestBaseDir = win32.join(vm.localAppData, 'card031-lab-' + batchId)
  const tasks = createTaskPlan({ batchId, revision, guestBaseDir, hostEntryRel })
  assert.deepEqual(tasks.map(t => t.scenario + ':' + t.side), [...AUTHORIZED_SEQUENCE])

  // plan.json written into host bundle dir (reachable from guest via read-only share).
  writeExclusive(join(bundleDir, 'plan.json'), JSON.stringify({ batchId, revision, tasks: tasks.map(t => ({ index: t.index, taskId: t.taskId, scenario: t.scenario, side: t.side })) }, null, 2) + '\n')
  const shareBundleDir = mapToReadOnlyShare(mainRepo, bundleDir, rawOpts.shareRoot)
  mkdirSync(evidenceDir, { recursive: true })

  const rows = []
  let stoppedAtIndex = null
  for (const task of tasks) {
    const taskEvDir = join(evidenceDir, task.taskId)
    mkdirSync(taskEvDir, { recursive: true })
    const res = await transport.runGuestTask({ taskIndex: task.index + 1, shareBundleDir, guestBaseDir })
    const ev = res.evidence ?? {}, cl = res.cleanup ?? {}
    if (ev.taskId && ev.taskId !== task.taskId) throw new Error('EVIDENCE_TASK_MISMATCH:' + ev.taskId)
    assert.equal(cl.taskId, task.taskId, 'CLEANUP_TASK_ID_MISMATCH')
    const remaining = Array.isArray(cl.remaining) ? cl.remaining : ['UNKNOWN_REMAINING']
    const cleanupOk = cl.cleaned === true && remaining.length === 0 && cl.dailyUntouched !== false
    const receiptOk = ev.labReceipt?.ok === true
    const hostResultOk = ev.hostResult?.ok === true
    const taskOk = receiptOk && hostResultOk && cleanupOk && res.runnerErrors.length === 0

    writeExclusive(join(taskEvDir, 'lab-receipt.json'), JSON.stringify(ev.labReceipt ?? null, null, 2) + '\n')
    writeExclusive(join(taskEvDir, 'host-result.json'), JSON.stringify(ev.hostResult ?? null, null, 2) + '\n')
    writeExclusive(join(taskEvDir, 'events.jsonl'), ev.eventsText ?? '')
    writeExclusive(join(taskEvDir, 'guest-cleanup.json'), JSON.stringify(cl, null, 2) + '\n')
    const row = {
      index: task.index, taskId: task.taskId, scenario: task.scenario, side: task.side,
      ok: taskOk, receiptOk, hostResultOk, cleanupOk,
      outerTimedOut: ev.labReceipt?.outerTimedOut ?? null,
      hostExitCode: ev.labReceipt?.hostExitCode ?? cl.guestExitCode ?? null,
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
  const batchReport = {
    ok: rows.length === 4 && rows.every(r => r.ok), schema: 'card031-lab-batch/1', batchId, revision,
    sourceArchive: summary.sourceArchive, targetSha256: summary.targetSha256, appAsarSha256: summary.appAsarSha256,
    guestBaseDir, shareBundleDir, bundleDir, evidenceDir,
    expectedSequence: [...AUTHORIZED_SEQUENCE], completedCount: rows.length,
    stoppedEarly: rows.length < 4, stoppedAtIndex,
    notRun: rows.length < 4 ? tasks.slice(rows.length).map(t => t.taskId) : [],
    rows,
    note: 'Transport and cleanup verification only. Task-level end-to-end031 metrics and batchId accounting belong to lead/session.',
  }
  writeExclusive(join(evidenceDir, 'batch-summary.json'), JSON.stringify(batchReport, null, 2) + '\n')
  return batchReport
}
