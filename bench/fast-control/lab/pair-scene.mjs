// Shared observation, identity, single-session consent and teardown. No business operation here.
import assert from 'node:assert/strict'
import { appendFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { selectWindow } from '../../harness/programs.mjs'
import { scenario } from '../../rc4/host/scenarios.mjs'
import { compileFixture, guardWindow, startFixture } from '../interference/lab-unattended/t1-scene.mjs'
import { baseline05, setupLimit05 } from './guard05-contract.mjs'
import { checkObservations05, checkSeparateProcesses } from './guard05-verdict.mjs'
import { preparedBaseline, preparedLimit, shellBaseline } from './prepared-a.mjs'

async function waitForA(id, window, fixture, mode) {
  const limit = mode.preparedA ? preparedLimit : setupLimit05
  const readBaseline = mode.shellWitness ? shellBaseline : mode.preparedA ? preparedBaseline : baseline05
  const deadline = performance.now() + limit
  while (performance.now() < deadline) {
    assert.ok(fixture.child.exitCode === null && !fixture.child.signalCode, 'A exited during startup')
    const now = Date.now()
    assert.ok(now - fixture.ready.wall < limit, 'A startup timed out')
    const baseline = readBaseline(id, window, fixture.events, now)
    if (baseline) return baseline
    await delay(25) // observe only; no activation, input or second attempt
  }
  assert.fail('A startup timed out')
}

export async function runMonitoredPair({ cua, id, receipt, recheck, trackFixtures }, { kind, checkPrefix, expected, perform }) {
  const mode = scenario(receipt.feature)
  assert.ok(mode.labKind === kind && (mode.v030Guard05 || mode.v030Focus) && mode.backendRevision === receipt.build.backendRevision && id === receipt.id)
  const { root, exe } = compileFixture(true, kind === 'focus', mode.preparedA, mode.buttonMessage, mode.shellWitness)
  assert.equal(root, receipt.scratch)
  const file = name => join(root, kind + '-' + name)
  const fx = {}, windows = {}, streams = {}, before = {}, after = {}
  const row = receipt[kind] = { setup: { status: 'not-ready' }, streams, before, after, exe, closed: false }
  row.launcher = { pid: process.pid, parentPid: process.ppid } // guest Node, not the VM host or an authorization source
  const roles = ['A', 'B']
  const run = async (program, label) => JSON.parse((await cua.run(program, label)).text.split('\n')[0])
  const guard = role => guardWindow('lab05' + role, windows[role].windowId, windows[role].title)
  const check = count => {
    if (mode.buttonMessage) checkSeparateProcesses(receipt.provider, windows)
    for (const role of roles) assert.ok(fx[role].child.exitCode === null && !fx[role].child.signalCode)
    return checkPrefix(id, windows, streams, count, Date.now(), row.setup.baseline, mode.preparedA, mode.buttonMessage, mode.shellWitness)
  }
  const observe = async (states, count) => {
    for (const role of roles) {
      await recheck(windows[role].pid)
      check(count)
      const program = guard(role) + '\n' + [
        'const tree = await W.getAccessibilityTree();',
        'inspect(JSON.stringify({tree, appHandle: APP.appHandle, windowId: WID, title: TTL}));',
      ].join('\n')
      states[role] = await run(program, 'Observe ' + role + [' before', ' middle', ' after'][count])
      check(count)
    }
    checkObservations05(states, windows, count ? expected(id) : '', mode.shellWitness)
  }
  const start = async role => {
    const title = 'D5' + role + ' ' + id, stream = file(role + '.jsonl')
    writeFileSync(stream, '', { flag: 'wx' })
    streams[role] = [] // retain events even when the launch fails before a valid Shown
    fx[role] = await startFixture(exe, role.toLowerCase(), title, role === 'A' ? 40 : 560,
      event => appendFileSync(stream, JSON.stringify(event) + '\n'), streams[role])
    const { pid, ready } = fx[role]
    windows[role] = { pid, title, hwnd: ready.windowHwnd, windowId: String(ready.windowHwnd) }
  }
  try {
    try {
      await start('A')
      const baseline = await waitForA(id, windows.A, fx.A, mode)
      if (mode.preparedA || mode.shellWitness) {
        // The ordinary desktop idle, lock, process and provider checks run again BEFORE B exists.
        trackFixtures([{ ProcessId: windows.A.pid, ExecutablePath: exe }])
        await recheck(windows.A.pid)
        assert.ok(fx.A.child.exitCode === null && !fx.A.child.signalCode)
        assert.deepEqual((mode.shellWitness ? shellBaseline : preparedBaseline)(id, windows.A, streams.A, Date.now()), baseline)
      }
      row.setup = { status: 'ready', baseline }
    } catch (error) {
      row.setup.reason = error.message.split('\n')[0]
      throw new Error('A foreground not ready: ' + row.setup.reason, { cause: error })
    }
    await start('B')
    trackFixtures(roles.map(role => ({ ProcessId: windows[role].pid, ExecutablePath: exe })))
    const app = new RegExp('^' + RegExp.escape(exe) + '$', 'i')
    for (const role of roles) {
      const w = windows[role]
      await recheck(w.pid)
      check(0)
      const info = await run(selectWindow({ app, title: w.title }), 'Select fixture ' + role)
      assert.ok(info.title === w.title && info.windowId === w.windowId && info.isOnScreen === true)
      check(0)
      await cua.run('globalThis.lab05' + role + ' = globalThis.fx;', 'Retain fixture ' + role)
    }
    await observe(before, 0)
    await recheck(windows.B.pid)
    check(0)
    assert.deepEqual(cua.elicitations.map(e => e.result), [{ action: 'accept', content: { decision: 'Allow for this session' } }])
    const request = row.request = { id, hostPid: receipt.provider.host.pid, backendRevision: mode.backendRevision,
      archive: receipt.archive, appHandle: before.B.appHandle, windows, baseline: row.setup.baseline, issuedAt: Date.now() }
    await perform({ id, cua, row, file, request, check, observe, run, guard, recheck, mode })
    await observe(after, 2)
    for (const role of roles) {
      await recheck(windows[role].pid)
      check(2)
      const shot = await cua.run(guard(role) + '\ninspect(await W.getScreenshot());', 'Screenshot ' + role)
      const images = shot.content.filter(c => c.type === 'image')
      assert.ok(images.length === 1 && images[0].mimeType === 'image/png' && images[0].data)
      receipt['png' + role] = images[0].data
    }
    await delay(300) // drain independent window events; never retry a request or an input
    check(2)
  } finally {
    try { await fx.B?.close() } finally {
      try { await fx.A?.close() } finally { trackFixtures([]) }
    }
    row.closed = true
  }
}
