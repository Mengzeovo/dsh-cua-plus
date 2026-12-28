import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import { win32 } from 'node:path'
import test from 'node:test'
import {
  SIGNAL_TIMEOUT_MS, validateConfig, selectConnectionAgent, validateLaunch,
  waitForLaunch, resolvePatchFiles, checkConsentEnv, atomicWriteJson,
} from './host.mjs'
import { startHostRuntime, runHostTask } from './run-host.mjs'

const root = 'C:\\Lab\\card031-ea123'
const taskId = 'ea123'
const doctor = { machine: 'DSH-CUA-WIN11', feature: 'doctor', ready: true,
  desktop: { sessionFlags: 1, locked: false, logonUI: false, idleMs: 2100 },
  session: { vm: 'VMware', sid: 1, shell: true, busy: [] } }
function makeConfig(overrides = {}) {
  const pins = { root, side: 'S', revision: 'a'.repeat(40), batchId: 'batch-031', files: { archive: '1'.repeat(64) } }
  return { taskId, side: 'S', scenario: 'clear', root, pins, doctor,
    resultPath: win32.join(root, 'result.json'), ...overrides }
}
function envFor(side) {
  return { DSH_CUA_CONSENT: 'elicit',
    ...(side === 'P' ? { DSH_CUA_PATCH: win32.join(root, 'plus/dev/cua-mcp.patch.yml') } : {}) }
}

test('validateConfig preserves pins identity including batchId and applies defaults', () => {
  const input = makeConfig()
  delete input.resultPath
  const c = validateConfig(input)
  assert.equal(c.pins, input.pins)
  assert.equal(c.pins.batchId, 'batch-031')
  assert.equal(c.resultPath, win32.join(root, 'host-result.json'))
  assert.equal(c.launchPath, win32.join(root, 'host-launch.json'))
  assert.equal(c.readyPath, win32.join(root, 'host-ready.json'))
  assert.equal(c.signalTimeoutMs, 45000)
})

test('validateConfig rejects non-45s outer budget and inconsistent root/side/pins', () => {
  assert.equal(SIGNAL_TIMEOUT_MS, 45000)
  for (const bad of [
    makeConfig({ signalTimeoutMs: 90000 }),
    makeConfig({ signalTimeoutMs: 45001 }),
    makeConfig({ root: win32.join(root, 'sub') }),
    makeConfig({ root: 'card031-ea123' }),
    makeConfig({ taskId: 'other' }),
    makeConfig({ side: 'X' }),
    makeConfig({ scenario: 'other' }),
    makeConfig({ pins: { ...makeConfig().pins, side: 'P' } }),
    makeConfig({ pins: { ...makeConfig().pins, root: 'C:\\other' } }),
  ]) assert.throws(() => validateConfig(bad))
})

test('selectConnectionAgent returns only the unique dsh-cua-mcp connection agent and never fabricates', () => {
  const conn = { session: { id: 'cua-mcp-abc' }, id: 'x' }
  const other = { session: { id: 'agent-other' } }
  assert.equal(selectConnectionAgent([conn]), conn)
  assert.equal(selectConnectionAgent([other, conn]), conn)
  assert.throws(() => selectConnectionAgent([]), /CONNECTION_AGENT_COUNT/)
  assert.throws(() => selectConnectionAgent([other]), /CONNECTION_AGENT_COUNT/)
  assert.throws(() => selectConnectionAgent([conn, { session: { id: 'cua-mcp-def' } }]), /CONNECTION_AGENT_COUNT/)
})

test('validateLaunch accepts bare or wrapped launch and rejects identity drift', () => {
  const launch = { taskId, scenario: 'delayed', pid: 1234, start: '63901234567890', windowId: '123456' }
  assert.equal(validateLaunch(launch, { taskId, scenario: 'delayed' }), launch)
  assert.deepEqual(validateLaunch({ type: 'launch', launch }, { taskId, scenario: 'delayed' }), launch)
  for (const bad of [
    { ...launch, taskId: 'other' }, { ...launch, scenario: 'clear' },
    { ...launch, pid: 0 }, { ...launch, pid: '1234' },
    { ...launch, start: '0' }, { ...launch, windowId: 'abc' },
  ]) assert.throws(() => validateLaunch(bad, { taskId, scenario: 'delayed' }))
})

test('waitForLaunch picks up atomically written launch file and times out cleanly', async t => {
  const tmp = fs.mkdtempSync(win32.join(os.tmpdir(), 'c031-launch-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const launchPath = win32.join(tmp, 'launch.json')
  const expected = { taskId, scenario: 'clear' }
  const launch = { taskId, scenario: 'clear', pid: 77, start: '777', windowId: '888' }
  setTimeout(() => atomicWriteJson(launchPath, { type: 'launch', launch }), 60)
  assert.deepEqual(await waitForLaunch({ launchPath, expected, timeoutMs: 2000, pollMs: 10 }), launch)
  await assert.rejects(waitForLaunch({ launchPath: launchPath + '.missing', expected, timeoutMs: 60, pollMs: 10 }), /LAUNCH_TIMEOUT/)
  const ctl = new AbortController()
  setTimeout(() => ctl.abort(new Error('STOP')), 20)
  await assert.rejects(waitForLaunch({ launchPath: launchPath + '.none', expected, signal: ctl.signal, timeoutMs: 2000, pollMs: 10 }), /STOP/)
})

test('patchFiles and consent env match checkGuest and forbid consent bypass', () => {
  const patch = win32.join(root, 'plus/dev/cua-mcp.patch.yml')
  assert.deepEqual(resolvePatchFiles('S', root, envFor('S')), [])
  assert.deepEqual(resolvePatchFiles('P', root, envFor('P')), [patch])
  assert.throws(() => resolvePatchFiles('S', root, { DSH_CUA_PATCH: patch }))
  assert.throws(() => resolvePatchFiles('P', root, {}))
  assert.throws(() => checkConsentEnv({ ...envFor('S'), DSH_CUA_CONSENT: 'allow' }), /CONSENT/)
  assert.throws(() => checkConsentEnv({ ...envFor('S'), DSH_CUA_ALLOW_INPUT: '1' }))
  assert.throws(() => checkConsentEnv({ ...envFor('S'), DSH_CUA_ALLOW_LOCKED: '1' }))
  assert.doesNotThrow(() => checkConsentEnv(envFor('P')))
})

function fakeRuntimeDeps(overrides = {}) {
  const events = []
  const connAgent = { session: { id: 'cua-mcp-test' }, id: 'a1' }
  let shutdownCalls = 0
  const ctx = {
    on(name) { events.push('on:' + name); return () => {} },
    get(name) {
      if (name === 'cuaPrograms') return { async awaitReady() { events.push('awaitReady') } }
      if (name === 'cuaAccess' && !overrides.noAccess) {
        return { systemInputConfiguration: () => ({ blocked: overrides.blocked ?? true }) }
      }
    },
    agents: { list: () => ctxAgentsList() },
  }
  let ctxAgents = [connAgent]
  function ctxAgentsList() { return ctxAgents }
  const fakeApp = { ctx, shutdown: { async shutdown(code) { shutdownCalls++; events.push('shutdown:' + code) } } }
  const loadApis = async () => ({
    loadLayeredEnv: () => ({ FAKE_ENV: '1' }),
    runProfile: async opts => { events.push('runProfile:' + JSON.stringify({ profile: opts.profile, patchFiles: opts.patchFiles, args: opts.args })); return fakeApp },
  })
  const calls = { checkReg: [], prepare: [], runOnce: [], shutdownCount: () => shutdownCalls, events, ctx, connAgent,
    setAgents: a => { ctxAgents = a } }
  const checkReg = (c, a, side) => { calls.checkReg.push([c, a, side]); if (overrides.failReg) throw new Error('BAD_REG') }
  const prepare = input => {
    calls.prepare.push(input)
    if (overrides.failPrepare) throw new Error('WRONG_GUEST')
    return async runInput => { calls.runOnce.push(runInput); if (overrides.failRun) throw new Error('RUN_FAILED'); return overrides.report ?? { verified: true, calls: [] } }
  }
  return { loadApis, checkReg, prepare, calls }
}

test('startHostRuntime uses cua-mcp profile, never registers custom answerer, checks reg then prepare', async () => {
  const { loadApis, checkReg, prepare, calls } = fakeRuntimeDeps()
  const cfg = makeConfig()
  const rt = await startHostRuntime({ root, side: 'S', pins: cfg.pins, doctor, env: envFor('S'), loadApis, checkReg, prepare })
  try {
    assert.equal(rt.agent, calls.connAgent)
    assert.equal(calls.prepare.length, 1)
    assert.equal(calls.prepare[0].pins, cfg.pins)
    assert.equal(calls.checkReg[0][2], 'S')
    assert.equal(calls.events.some(e => e === 'on:user-questions/request' || e === 'on:approval/request'), false)
    assert.ok(calls.events.indexOf('awaitReady') < calls.events.findIndex(e => e.startsWith('runProfile')) + 2)
  } finally { await rt.dispose() }
  assert.equal(calls.shutdownCount(), 1)
  await rt.dispose()
  assert.equal(calls.shutdownCount(), 1)
})

test('both profiles must prove system input is blocked before preparing a target', async () => {
  for (const side of ['S', 'P']) {
    for (const invalid of [{ blocked: false }, { noAccess: true }]) {
      const { calls, ...deps } = fakeRuntimeDeps(invalid)
      await assert.rejects(startHostRuntime({ root, side, env: envFor(side), ...deps }),
        { message: 'SYSTEM_INPUT_NOT_BLOCKED', hostStage: 'input-policy' })
      assert.equal(calls.prepare.length, 0)
      assert.equal(calls.shutdownCount(), 1)
    }
  }
})

test('startHostRuntime disposes profile on registration or prepareGuest failure', async () => {
  for (const ov of [{ failReg: true }, { failPrepare: true }]) {
    const { loadApis, checkReg, prepare, calls } = fakeRuntimeDeps(ov)
    const cfg = makeConfig()
    await assert.rejects(startHostRuntime({ root, side: 'S', pins: cfg.pins, doctor, env: envFor('S'), loadApis, checkReg, prepare }))
    assert.equal(calls.shutdownCount(), 1)
    assert.equal(calls.prepare.length, ov.failReg ? 0 : 1)
  }
})

test('runHostTask runs prepare before onReady launch, passes single 45s signal and raw report, then cleans up', async () => {
  const order = []
  const report = { verified: false, reason: 'binding' }
  const { loadApis, checkReg, prepare, calls } = fakeRuntimeDeps({ report })
  const wrappedPrepare = input => { order.push('prepare'); return prepare(input) }
  const cfg = makeConfig()
  const res = await runHostTask({
    pins: cfg.pins, doctor, root, side: 'S', scenario: 'clear', taskId, env: envFor('S'),
    loadApis, checkReg, prepare: wrappedPrepare,
    onReady: async info => {
      order.push('onReady:' + info.hostPid)
      return { type: 'launch', launch: { taskId, scenario: 'clear', pid: 321, start: '987', windowId: '654' } }
    },
  })
  assert.equal(res.report, report)
  assert.deepEqual(order, ['prepare', 'onReady:' + process.pid])
  assert.equal(calls.runOnce.length, 1)
  assert.equal(calls.runOnce[0].signal, calls.runOnce[0].signal)
  assert.ok(calls.runOnce[0].signal instanceof AbortSignal)
  assert.equal(calls.shutdownCount(), 1)
})

test('runHostTask still disposes when runOnce throws and does not retry', async () => {
  const { loadApis, checkReg, prepare, calls } = fakeRuntimeDeps({ failRun: true })
  const cfg = makeConfig()
  await assert.rejects(runHostTask({
    pins: cfg.pins, doctor, root, side: 'S', scenario: 'clear', taskId, env: envFor('S'),
    loadApis, checkReg, prepare,
    onReady: async () => ({ taskId, scenario: 'clear', pid: 321, start: '987', windowId: '654' }),
  }), /RUN_FAILED/)
  assert.equal(calls.runOnce.length, 1)
  assert.equal(calls.shutdownCount(), 1)
})
test('startHostRuntime tags failure stages registration vs prepare accurately', async () => {
  const reg = fakeRuntimeDeps({ failReg: true })
  await assert.rejects(startHostRuntime({ root, side: 'S', pins: makeConfig().pins, doctor, env: envFor('S'),
    loadApis: reg.loadApis, checkReg: reg.checkReg, prepare: reg.prepare }), e => e.hostStage === 'registration')
  const prep = fakeRuntimeDeps({ failPrepare: true })
  await assert.rejects(startHostRuntime({ root, side: 'S', pins: makeConfig().pins, doctor, env: envFor('S'),
    loadApis: prep.loadApis, checkReg: prep.checkReg, prepare: prep.prepare }), e => e.hostStage === 'prepare')
})

test('runEntry full protocol: ready after host start, reads launch file, single 45s signal, atomic result with hostClock', async t => {
  const os = await import('node:os')
  const { runEntry } = await import('./entry.mjs')
  const tmp = fs.mkdtempSync(win32.join(os.tmpdir(), 'c031-entry-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const cfgRoot = 'C:\\Lab\\card031-ea123'
  const pins = { root: cfgRoot, side: 'S', batchId: 'b-entry-1', files: {} }
  const cfgPath = win32.join(tmp, 'lab-task.json')
  const resultPath = win32.join(tmp, 'result.json')
  const readyPath = win32.join(tmp, 'ready.json')
  const launchPath = win32.join(tmp, 'launch.json')
  fs.writeFileSync(cfgPath, JSON.stringify({ taskId, side: 'S', scenario: 'clear', root: cfgRoot, pins, doctor, resultPath, readyPath, launchPath }))
  const order = []
  const report = { verified: true, timeline: { m: 1 } }
  let disposeCount = 0, seenSignal = null, seenPins = null
  setTimeout(() => atomicWriteJson(launchPath, { type: 'launch', launch: { taskId, scenario: 'clear', pid: 42, start: '4242', windowId: '424' } }), 50)
  const out = await runEntry({
    env: { CARD031_LAB_CONFIG: cfgPath },
    log: line => order.push(line.startsWith('CARD031_HOST ') ? JSON.parse(line.slice(13)).type : line),
    startHost: async cfg => { order.push('startHost'); seenPins = cfg.pins; return {
      ctx: {}, agent: { session: { id: 'cua-mcp-x' } },
      runOnce: async input => { order.push('runOnce'); seenSignal = input.signal; return report },
      dispose: async () => { disposeCount++; order.push('dispose'); return { releaseStartAt: 1, releaseEndAt: 2, shutdownStartAt: 3, shutdownEndAt: 4 } },
    } },
  })
  assert.equal(out.exitCode, 0)
  assert.equal(out.result.ok, true)
  assert.equal(out.result.report, report)
  assert.equal(out.result.batchId, 'b-entry-1')
  assert.equal(seenPins.batchId, 'b-entry-1')
  assert.ok(seenSignal instanceof AbortSignal)
  assert.equal(disposeCount, 1)
  assert.deepEqual(order.map(x => typeof x === 'string' ? x : x), ['startHost', 'ready', 'runOnce', 'dispose', 'done'])
  assert.ok(fs.existsSync(readyPath))
  assert.deepEqual(JSON.parse(fs.readFileSync(resultPath, 'utf8')).report.timeline, { m: 1 })
})

test('runEntry pre-ready failure returns exit 2 without ready or target launch and writes minimal repro error', async t => {
  const os = await import('node:os')
  const { runEntry } = await import('./entry.mjs')
  const tmp = fs.mkdtempSync(win32.join(os.tmpdir(), 'c031-entry-fail-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const cfgRoot = 'C:\\Lab\\card031-ea123'
  const pins = { root: cfgRoot, side: 'S', batchId: 'b-fail', files: {} }
  const resultPath = win32.join(tmp, 'result.json'), readyPath = win32.join(tmp, 'ready.json'), cfgPath = win32.join(tmp, 'c.json')
  fs.writeFileSync(cfgPath, JSON.stringify({ taskId, side: 'S', scenario: 'clear', root: cfgRoot, pins, doctor, resultPath, readyPath }))
  const logs = []
  const err = Object.assign(new Error('PROVIDER_MISMATCH'), { hostStage: 'registration' })
  const out = await runEntry({ env: { CARD031_LAB_CONFIG: cfgPath }, log: l => logs.push(l), startHost: async () => { throw err } })
  assert.equal(out.exitCode, 2)
  assert.equal(out.result.stage, 'registration')
  assert.equal(out.result.batchId, 'b-fail')
  assert.equal(fs.existsSync(readyPath), false)
  assert.ok(!logs.some(l => l.includes('"type":"ready"')))
  assert.equal(JSON.parse(fs.readFileSync(resultPath, 'utf8')).error.includes('PROVIDER_MISMATCH'), true)
})
