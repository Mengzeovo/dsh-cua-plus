import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runBatch } from './orchestrator.mjs'
import { RC4_ASAR_SHA256 } from './plan.mjs'

const REV = 'c'.repeat(40)

function makeDirs() {
  const base = mkdtempSync(join(tmpdir(), 'c031-orch-'))
  const mainRepo = join(base, 'main')
  mkdirSync(mainRepo, { recursive: true })
  return { base, mainRepo, workDir: join(mainRepo, 'work'), evidenceDir: join(mainRepo, 'ev'), cleanup: () => rmSync(base, { recursive: true, force: true }) }
}

function mockStage(destDir, revision) {
  mkdirSync(destDir, { recursive: true })
  return { revision, sourceArchive: '1'.repeat(64), targetSha256: '2'.repeat(64), appAsarSha256: RC4_ASAR_SHA256 }
}

test('runBatch local preflight rejects missing/unverified runtimeDir with ZERO transport or bundle calls', async () => {
  for (const runtimeDir of [undefined, '']) {
    const d = makeDirs()
    try {
      let transportCalls = 0, stageCalls = 0
      const transport = { preflightVm: () => { transportCalls++; return {} }, runGuestTask: async () => { transportCalls++; return {} } }
      await assert.rejects(runBatch({ revision: REV, runtimeDir, plusDir: 'unused', mainRepo: d.mainRepo, workDir: d.workDir, evidenceDir: d.evidenceDir, batchId: 'b01' },
        { transport, stageBundle: () => { stageCalls++; return {} } }))
      assert.equal(transportCalls, 0, 'transport must NEVER be touched when local preflight fails')
      assert.equal(stageCalls, 0)
    } finally { d.cleanup() }
  }
})

test('runBatch runs exactly clear S, clear P, delayed P, delayed S serially and records all evidence', async () => {
  const d = makeDirs()
  try {
    const seen = []
    const transport = {
      preflightVm: async () => ({ machine: 'DSH-CUA-WIN11', localAppData: 'C:\\Users\\Lab\\AppData\\Local', readOnlyShare: true }),
      runGuestTask: async ({ taskIndex, shareBundleDir, guestBaseDir }) => {
        const plan = JSON.parse(readFileSync(join(d.workDir, 'bundle', 'plan.json'), 'utf8'))
        const t = plan.tasks[taskIndex - 1]
        seen.push(t.scenario + ':' + t.side)
        assert.ok(guestBaseDir.endsWith('card031-lab-b02'))
        assert.ok(shareBundleDir.startsWith('\\\\vmware-host\\Shared Folders\\plus\\'))
        return {
          evidence: { taskId: t.taskId, labReceipt: { ok: true, outerTimedOut: false, report: { verified: true, elapsedMs: 1200 } }, hostResult: { ok: true }, eventsText: '{"ok":1}\n' },
          cleanup: { taskId: t.taskId, cleaned: true, remaining: [], dailyUntouched: true, baseCleaned: true, guestExitCode: 0, guestDurationMs: 2500 },
          runnerErrors: [],
        }
      },
    }
    const r = await runBatch({ revision: REV, runtimeDir: 'mock-rt', plusDir: 'mock-plus', mainRepo: d.mainRepo, workDir: d.workDir, evidenceDir: d.evidenceDir, batchId: 'b02' },
      { transport, preflightLocal: () => ({ appAsar: RC4_ASAR_SHA256 }), stageBundle: ({ destDir, revision }) => mockStage(destDir, revision) })
    assert.deepEqual(seen, ['clear:S', 'clear:P', 'delayed:P', 'delayed:S'])
    assert.equal(r.ok, true)
    assert.equal(r.completedCount, 4)
    assert.equal(r.stoppedEarly, false)
    assert.deepEqual(r.notRun, [])
    for (const row of r.rows) {
      assert.ok(existsSync(join(d.evidenceDir, row.taskId, 'lab-receipt.json')))
      assert.ok(existsSync(join(d.evidenceDir, row.taskId, 'host-result.json')))
      assert.ok(existsSync(join(d.evidenceDir, row.taskId, 'events.jsonl')))
      assert.ok(existsSync(join(d.evidenceDir, row.taskId, 'guest-cleanup.json')))
    }
    assert.ok(existsSync(join(d.evidenceDir, 'batch-summary.json')))
  } finally { d.cleanup() }
})

for (const mode of ['unverified-receipt', 'leftover-process', 'outer-timeout']) {
  test('runBatch stops immediately without retry on failure mode: ' + mode, async () => {
    const d = makeDirs()
    try {
      const calls = []
      const failAt = 2
      const transport = {
        preflightVm: async () => ({ machine: 'DSH-CUA-WIN11', localAppData: 'C:\\Users\\Lab\\AppData\\Local' }),
        runGuestTask: async ({ taskIndex }) => {
          calls.push(taskIndex)
          const tids = ['c031-b03-1', 'c031-b03-2', 'c031-b03-3', 'c031-b03-4']
          const id = tids[taskIndex - 1]
          const fail = taskIndex === failAt
          return {
            evidence: { taskId: id, labReceipt: { ok: !(fail && mode !== 'leftover-process'), outerTimedOut: fail && mode === 'outer-timeout', report: { verified: !(fail && mode === 'unverified-receipt') } }, hostResult: { ok: !(fail && mode === 'unverified-receipt') }, eventsText: '' },
            cleanup: { taskId: id, cleaned: !(fail && mode === 'leftover-process'), remaining: fail && mode === 'leftover-process' ? [1234] : [], dailyUntouched: true, guestExitCode: 1 },
            runnerErrors: [],
          }
        },
      }
      const r = await runBatch({ revision: REV, runtimeDir: 'mock-rt', plusDir: 'mock-plus', mainRepo: d.mainRepo, workDir: d.workDir, evidenceDir: d.evidenceDir, batchId: 'b03' },
        { transport, preflightLocal: () => ({}), stageBundle: ({ destDir, revision }) => mockStage(destDir, revision) })
      assert.deepEqual(calls, [1, 2], 'must run task 1, fail task 2 once (no retry), and never run tasks 3/4')
      assert.equal(r.ok, false)
      assert.equal(r.stoppedEarly, true)
      assert.equal(r.stoppedAtIndex, 1)
      assert.deepEqual(r.notRun, ['c031-b03-3', 'c031-b03-4'])
      if (mode === 'outer-timeout') assert.equal(r.rows[1].outerTimedOut, true)
    } finally { d.cleanup() }
  })
}
