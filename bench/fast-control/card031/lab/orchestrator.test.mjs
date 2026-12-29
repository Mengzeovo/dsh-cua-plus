import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runBatch, runStockOnce } from './orchestrator.mjs'
import { parseArgs } from './run-batch.mjs'
import { DSH_ASAR_SHA256 } from './plan.mjs'

const REV = 'c'.repeat(40)

function resultFor(task, batchId) {
  const { taskId, scenario, side } = task
  const launch = {taskId,scenario,pid:200,start:'456',windowId:'761'}
  const target = {...launch,appHandle:'card'}
  const fields = {编号:'',备注:'',标题:''}, events = [], observations = []
  let receipt = null
  function event(kind, writes, more) {
    events.push({...launch,seq:events.length+1,at:events.length*3000,kind,receipt,fields:{...fields},...more})
    if(writes!=null) observations.push({...target,fields:{...fields},writes,receipt})
  }
  if(scenario==='delayed')fields.标题=null
  event('shown', scenario === 'delayed' ? 0 : null)
  fields.标题 = ''
  event('ready', 0, scenario === 'delayed' ? { delayStartedAt: 0 } : {})
  for(const [i,field] of Object.keys(fields).entries()){
    const value=fields[field]=['R031-01-','N031-02-','T031-03-'][i]+taskId
    event('write',i+1,{field,value})
  }
  event('confirm',null,{button:'确认'});receipt='OK-R031-'+taskId
  event('receipt',4,{value:receipt}); event('closed')
  const calls=[{name:'cua_run_code'},{name:side==='S'?'cua_run_code':'cua_fast_form'}]
  const report={...task,revision:REV,verificationScope:'functional',verified:true,cleanup:{verified:true},target,observations,events,calls}
  const files={archive:'1'.repeat(64),target:'2'.repeat(64),asar:DSH_ASAR_SHA256}
  const labReceipt={ok:true,batchId,pins:{files},outerTimedOut:false,report,launch,cleanup:{verified:true},timings:{hostExitCode:0}}
  return {outerCode:0,runnerErrors:[],evidence:{taskId,labReceipt,hostResult:{batchId,ok:true,report},eventsText:events.map(e=>JSON.stringify(e)).join('\n')},
    cleanup:{batchId,taskId,cleaned:true,remaining:[],dailyUntouched:true,baseCleaned:true,guestExitCode:0}}
}


function makeDirs() {
  const base = mkdtempSync(join(tmpdir(), 'c031-orch-'))
  const mainRepo = join(base, 'main')
  mkdirSync(mainRepo, { recursive: true })
  return { base, mainRepo, workDir: join(mainRepo, 'work'), evidenceDir: join(mainRepo, 'ev'), cleanup: () => rmSync(base, { recursive: true, force: true }) }
}

function mockStage(destDir, revision) {
  mkdirSync(destDir, { recursive: true })
  return { revision, sourceArchive: '1'.repeat(64), targetSha256: '2'.repeat(64), appAsarSha256: DSH_ASAR_SHA256 }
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

test('local cleanup failure is reported once and cannot hide a stopped run or turn into success', async () => {
  for (const mode of ['stopped', 'passed', 'threw']) {
    const d = makeDirs()
    const batchId = 'b04', original = new Error('PREFLIGHT_FAILED')
    let attempts = 0, runs = 0
    const transport = {
      async preflightVm() {
        if (mode === 'threw') throw original
        return { machine: 'DSH-CUA-WIN11', localAppData: 'C:/Lab' }
      },
      async runGuestTask({ taskIndex }) {
        runs++
        const plan = JSON.parse(readFileSync(join(d.workDir, 'bundle', 'plan.json'), 'utf8'))
        const result = resultFor(plan.tasks[taskIndex - 1], batchId)
        if (mode === 'stopped') result.evidence.labReceipt.ok = false
        return result
      },
    }
    try {
      const run = runBatch({ ...d, batchId, revision: REV, runtimeDir: 'mock' }, {
        transport, preflightLocal() {}, stageBundle: ({ destDir, revision }) => mockStage(destDir, revision),
        removeBundle() { attempts++; throw Object.assign(new Error('private-detail'), { code: 'EPERM' }) },
      })
      if (mode === 'threw') {
        await assert.rejects(run, error => error === original)
        assert.equal(runs, 0)
      } else {
        const report = await run
        assert.equal(report.ok, false)
        assert.equal(report.stoppedAtIndex, mode === 'stopped' ? 0 : null)
        assert.equal(runs, mode === 'stopped' ? 1 : 4)
        assert.deepEqual(report.rows.map(row => row.ok), mode === 'stopped' ? [false] : [true, true, true, true])
        const saved = JSON.parse(readFileSync(join(d.evidenceDir, 'batch-summary.json'), 'utf8'))
        assert.equal(saved.ok, false)
        assert.equal(saved.localCleanup.reason, 'EPERM')
      }
      assert.equal(attempts, 1)
      const local = JSON.parse(readFileSync(join(d.evidenceDir, 'local-cleanup.json'), 'utf8'))
      assert.deepEqual(local, { batchId, removed: false, reason: 'EPERM', stage: 'remove-bundle' })
      assert.ok(existsSync(join(d.workDir, 'bundle')))
    } finally { d.cleanup() }
  }
})

test('distinguish a nonempty parent from a refused bundle without deleting unrelated files', async () => {
  const d = makeDirs()
  const extra = join(d.workDir, 'unrelated')
  const stop = new Error('offline stop')
  try {
    await assert.rejects(runStockOnce({ ...d, batchId: 'c77', revision: REV, runtimeDir: 'mock' }, {
      preflightLocal() {}, stageBundle({ destDir, revision }) { mkdirSync(extra); return mockStage(destDir, revision) },
      transport: { async preflightVm() { throw stop } },
    }), e => e === stop)
    const local = JSON.parse(readFileSync(join(d.evidenceDir, 'local-cleanup.json'), 'utf8'))
    assert.equal(local.removed, false)
    assert.equal(local.stage, 'remove-work-dir')
    assert.equal(local.reason, 'ENOTEMPTY')
    assert.equal(existsSync(extra), true)
    assert.equal(existsSync(join(d.workDir, 'bundle')), false)
  } finally { d.cleanup() }
})

test('local cleanup categories are bounded even for arbitrary paths, messages and codes', async () => {
  for (const [code, syscall, expected] of [['EBUSY', 'unlink', { reason: 'EBUSY', syscall: 'unlink' }],
    ['private-code', 'private-syscall', { reason: 'LOCAL_CLEANUP_FAILED' }]]) {
    const d = makeDirs(), stop = new Error('offline stop')
    try {
      await assert.rejects(runStockOnce({ ...d, batchId: 'c78', revision: REV, runtimeDir: 'mock' }, {
        preflightLocal() {}, stageBundle: ({ destDir, revision }) => mockStage(destDir, revision),
        transport: { async preflightVm() { throw stop } },
        removeBundle() { throw Object.assign(new Error('private-detail'), { code, syscall, path: 'private-path' }) },
      }), e => e === stop)
      const local = JSON.parse(readFileSync(join(d.evidenceDir, 'local-cleanup.json'), 'utf8'))
      assert.deepEqual(local, { batchId: 'c78', removed: false, stage: 'remove-bundle', ...expected })
      assert.ok(existsSync(join(d.workDir, 'bundle')))
    } finally { d.cleanup() }
  }
})

test('a refused local receipt cannot erase the first stopped row or overwrite the existing path', async () => {
  const d = makeDirs()
  const receipt = join(d.evidenceDir, 'local-cleanup.json')
  try {
    await assert.rejects(runBatch({ ...d, batchId: 'b05', revision: REV, runtimeDir: 'mock' }, {
      preflightLocal() {}, stageBundle: ({ destDir, revision }) => mockStage(destDir, revision),
      transport: {
        async preflightVm() { return { machine: 'DSH-CUA-WIN11', localAppData: 'C:/Lab' } },
        async runGuestTask() { mkdirSync(receipt); throw new Error('lost-transport') },
      },
    }), /refuse overwrite/)
    const saved = JSON.parse(readFileSync(join(d.evidenceDir, 'batch-summary.json'), 'utf8'))
    assert.equal(saved.ok, false)
    assert.equal(saved.stoppedAtIndex, 0)
    assert.equal(saved.localCleanup.removed, true)
    assert.equal(existsSync(receipt), true)
  } finally { d.cleanup() }
})

test('lab CLI rejects duplicate, ambiguous and scope-changing flags before any deployment', () => {
  const args = ['--revision', REV, '--runtime-dir', 'C:/Runtime', '--batch-id', 'b06',
    '--evidence-dir', 'C:/Evidence', '--work-dir', 'C:/Main/Work']
  assert.equal(parseArgs(args).batchId, 'b06')
  for (const extra of [['--batch-id', 'other'], ['--side', 'P'], ['--count', '4'], ['--mode', 'batch'],
    ['--__proto__', 'ignored'], ['--task-index', '2'], ['--work-dir'], ['--scenario', 'delayed']]) {
    assert.throws(() => parseArgs([...args, ...extra]))
  }
  for (const value of ['--side', '', '  ']) assert.throws(() => parseArgs(['--work-dir', value]))
})

test('stock-only entry dispatches just clear S once, even on failure, and accounts for cleanup separately', async () => {
  for (const mode of ['passed', 'wrong-identity', 'leftover', 'lost-transport']) {
    const d = makeDirs(), calls = []
    const batchId = 'b06'
    const expected = { index: 0, taskId: 'c031-b06-1', scenario: 'clear', side: 'S' }
    const transport = {
      async preflightVm() { return { machine: 'DSH-CUA-WIN11', localAppData: 'C:/Lab' } },
      async runGuestTask({ taskIndex, stockOnce }) {
        const plan = JSON.parse(readFileSync(join(d.workDir, 'bundle', 'plan.json'), 'utf8'))
        calls.push({ taskIndex, stockOnce, plan })
        if (mode === 'lost-transport') throw new Error('transport failed')
        const result = resultFor(expected, batchId)
        if (mode === 'wrong-identity') result.evidence.labReceipt.launch.pid++
        if (mode === 'leftover') result.cleanup.remaining = [100]
        return result
      },
    }
    try {
      const r = await runStockOnce({ ...d, batchId, revision: REV, runtimeDir: 'mock' }, {
        transport, preflightLocal() {}, stageBundle: ({ destDir, revision }) => mockStage(destDir, revision),
      })
      assert.deepEqual(calls, [{ taskIndex: 1, stockOnce: true, plan: { batchId, revision: REV, mode: 'stock-once', tasks: [expected] } }])
      assert.deepEqual(r.expectedSequence, ['clear:S'])
      assert.equal(r.mode, 'stock-once')
      assert.equal(r.verificationScope, 'functional')
      assert.equal(r.rows[0].verificationScope, 'functional')
      assert.equal(r.completedCount, 1)
      assert.equal(r.ok, mode === 'passed')
      assert.equal(r.stoppedAtIndex, mode === 'passed' ? null : 0)
      assert.deepEqual(r.notRun, [])
      assert.equal(r.localCleanup.removed, true)
      assert.equal(existsSync(d.workDir), false)
      assert.deepEqual(JSON.parse(readFileSync(join(d.evidenceDir, 'batch-summary.json'), 'utf8')), r)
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
        return resultFor(t, 'b02')
      },
    }
    const r = await runBatch({ revision: REV, runtimeDir: 'mock-rt', plusDir: 'mock-plus', mainRepo: d.mainRepo, workDir: d.workDir, evidenceDir: d.evidenceDir, batchId: 'b02' },
      { transport, preflightLocal: () => ({ appAsar: DSH_ASAR_SHA256 }), stageBundle: ({ destDir, revision }) => mockStage(destDir, revision) })
    assert.deepEqual(seen, ['clear:S', 'clear:P', 'delayed:P', 'delayed:S'])
    assert.equal(r.ok, true)
    assert.equal(existsSync(d.workDir), false)
    assert.equal(r.completedCount, 4)
    assert.equal(r.verificationScope, 'functional')
    assert.equal(r.stoppedEarly, false)
    assert.deepEqual(r.notRun, [])
    for (const row of r.rows) {
      assert.equal(row.verificationScope, 'functional')
      assert.ok(existsSync(join(d.evidenceDir, row.taskId, 'lab-receipt.json')))
      assert.ok(existsSync(join(d.evidenceDir, row.taskId, 'host-result.json')))
      assert.ok(existsSync(join(d.evidenceDir, row.taskId, 'events.jsonl')))
      assert.ok(existsSync(join(d.evidenceDir, row.taskId, 'guest-cleanup.json')))
    }
    assert.ok(existsSync(join(d.evidenceDir, 'batch-summary.json')))
  } finally { d.cleanup() }
})

for (const mode of ['unverified-receipt', 'wrong-scope', 'leftover-process', 'outer-timeout', 'missing-hash', 'stale-events', 'wrong-start', 'outer-code', 'judge-failure', 'lost-transport']) {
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
          const result = resultFor({taskId:id,side:fail?'P':'S',scenario:'clear'}, 'b03')
          if (fail) {
            if(mode==='unverified-receipt') result.evidence.hostResult.report.verified=false
            if (mode === 'wrong-scope') delete result.evidence.hostResult.report.verificationScope
            if(mode==='leftover-process') result.cleanup.remaining=[1234]
            if(mode==='outer-timeout') result.evidence.labReceipt.outerTimedOut=true
            if(mode==='missing-hash') delete result.cleanup.dailyUntouched
            if(mode==='stale-events') result.evidence.eventsText='{}'
            if(mode==='wrong-start') result.evidence.hostResult.report.target.start='999'
            if(mode==='outer-code') result.outerCode=1
            if (mode === 'lost-transport') throw new Error('private-detail')
            if (mode === 'judge-failure') {
              result.evidence.labReceipt.report.observations.length = 0
              result.evidence.stdoutTail = 'private-detail'
              result.evidence.stderrTail = 'Error: spawn failed EACCES private-detail'
            }
          }
          return result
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
      const diag = JSON.parse(readFileSync(join(d.evidenceDir, r.rows[1].taskId, 'transport.json'), 'utf8'))
      assert.doesNotMatch(JSON.stringify(diag), /private-detail/)
      if (mode === 'stale-events') assert.equal(diag.receiptError, 'EVENT_COPY_MISMATCH')
      if (mode === 'wrong-scope') assert.equal(diag.receiptError, 'WRONG_VERIFICATION_SCOPE')
      if (mode === 'lost-transport') assert.deepEqual(diag.errors, ['TRANSPORT_FAILURE'])
      if (mode === 'judge-failure') {
        assert.equal(diag.receiptError, 'MISSING_EVIDENCE')
        assert.deepEqual(diag.guestStderr.codes, ['EACCES'])
        assert.ok(diag.guestStdout.chars > 0)
      }
    } finally { d.cleanup() }
  })
}
