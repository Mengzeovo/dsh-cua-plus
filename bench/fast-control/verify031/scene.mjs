// Model-free shell-witness variant of lab/pair-scene. No direct business actions.
import assert from 'node:assert/strict'
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { selectWindow } from '../../harness/programs.mjs'
import { compileFixture, guardWindow, startFixture } from '../interference/lab-unattended/t1-scene.mjs'
import { checkSeparateProcesses } from '../lab/guard05-verdict.mjs'
import { shellBaseline } from '../lab/prepared-a.mjs'
import { checkFocusPrefix, checkFocusState } from '../lab/focus-verdict.mjs'
import { command } from './request.mjs'

async function waitForA(id, window, fixture) {
  const limit = 5000
  const deadline = performance.now() + limit
  while (performance.now() < deadline) {
    assert.ok(fixture.child.exitCode === null && !fixture.child.signalCode, 'A exited during startup')
    const now = Date.now()
    assert.ok(now - fixture.ready.wall < limit, 'A startup timed out')
    const baseline = shellBaseline(id, window, fixture.events, now)
    if (baseline) return baseline
    await delay(25) // observe only; no activation, input or second attempt
  }
  assert.fail('A startup timed out')
}

export async function runForm({ cua, id, receipt, recheck, trackFixtures }) {
  const { root, exe } = compileFixture(true, true, false, true, true)
  assert.equal(root, receipt.scratch)
  const file = name => join(root, 'form-' + name)
  const fx = {}, windows = {}, streams = {}, before = {}, after = {}
  const row = receipt.form = { setup: { status: 'not-ready' }, streams, before, after, exe, closed: false }
  row.launcher = { pid: process.pid, parentPid: process.ppid } // guest Node, not the VM host or an authorization source
  const roles = ['A', 'B']
  const run = async (program, label) => JSON.parse((await cua.run(program, label)).text.split('\n')[0])
  const guard = role => guardWindow('lab031' + role, windows[role].windowId, windows[role].title)
  const check = count => {
    checkSeparateProcesses(receipt.provider, windows)
    for (const role of roles) assert.ok(fx[role].child.exitCode === null && !fx[role].child.signalCode)
    return checkFocusPrefix(id, windows, streams, count, Date.now(), row.setup.baseline, false, true, true)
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
      const baseline = await waitForA(id, windows.A, fx.A)
      trackFixtures([{ ProcessId: windows.A.pid, ExecutablePath: exe }])
      await recheck(windows.A.pid)
      assert.ok(fx.A.child.exitCode === null && !fx.A.child.signalCode)
      assert.deepEqual(shellBaseline(id, windows.A, streams.A, Date.now()), baseline)
      row.setup = { status: 'ready', baseline }
    } catch (error) {
      row.setup.reason = error.message.split('\n')[0]
      throw new Error('shell baseline not ready: ' + row.setup.reason, { cause: error })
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
      await cua.run('globalThis.lab031' + role + ' = globalThis.fx;', 'Retain fixture ' + role)
    }
    await observe(before, 0)
    await recheck(windows.B.pid)
    check(0)
    assert.deepEqual(cua.elicitations.map(e => e.result), [{ action: 'accept', content: { decision: 'Allow for this session' } }])
    const request = row.request = { id, hostPid: receipt.provider.host.pid, backendRevision: receipt.revision,
      archive: receipt.archive, appHandle: before.B.appHandle, windows, baseline: row.setup.baseline, issuedAt: Date.now() }
    checkFocusState(before, row, '', true)
    writeFileSync(file('request.json'), JSON.stringify(request), { flag: 'wx' })
    const { code, description } = command(id)
    try {
      await cua.run(code, description, 45000)
    } finally {
      if (existsSync(file('task.json'))) row.task = JSON.parse(readFileSync(file('task.json'), 'utf8'))
    }
    await delay(1800) // drain both independent fixture streams before checking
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
