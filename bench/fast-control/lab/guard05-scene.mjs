// Only the isolated plugin owns business writes. This client observes, requests one sealed batch, then observes again.
import assert from 'node:assert/strict'
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { selectWindow } from '../../harness/programs.mjs'
import { scenario } from '../../rc4/host/scenarios.mjs'
import { compileFixture, guardWindow, startFixture } from '../interference/lab-unattended/t1-scene.mjs'
import { checkPrefix05, guard05Command, values05 } from './guard05-contract.mjs'
import { checkObservations05 } from './guard05-verdict.mjs'

export async function runGuard05({ cua, id, receipt, recheck, trackFixtures }) {
  const mode = scenario(receipt.feature)
  assert.ok(mode.v030Guard05 && mode.backendRevision === receipt.build.backendRevision && id === receipt.id)
  const { code, description } = guard05Command(id)
  const { root, exe } = compileFixture(true)
  assert.equal(root, receipt.scratch)
  const file = name => join(root, 'guard05-' + name)
  const fx = {}, windows = {}, streams = {}, before = {}, after = {}
  const row = receipt.guard05 = { streams, before, after, exe, closed: false }
  const roles = ['A', 'B']
  const run = async (program, label) => JSON.parse((await cua.run(program, label)).text.split('\n')[0])
  const guard = role => guardWindow('lab05' + role, windows[role].windowId, windows[role].title)
  const check = count => {
    for (const role of roles) assert.equal(fx[role].child.exitCode, null)
    checkPrefix05(id, windows, streams, count, Date.now())
  }
  const observe = async (states, count) => {
    for (const role of roles) {
      await recheck(windows[role].pid)
      const program = guard(role) + '\n' + [
        'const tree = await W.getAccessibilityTree();',
        'inspect(JSON.stringify({tree, appHandle: APP.appHandle, windowId: WID, title: TTL}));',
      ].join('\n')
      states[role] = await run(program, 'Observe ' + role + (count ? ' after' : ' before'))
      check(count)
    }
    checkObservations05(states, windows, count ? values05(id)[1] : '')
  }
  try {
    for (const role of roles) {
      const title = 'D5' + role + ' ' + id, stream = file(role + '.jsonl')
      writeFileSync(stream, '', { flag: 'wx' })
      fx[role] = await startFixture(exe, role.toLowerCase(), title, role === 'A' ? 40 : 560,
        event => appendFileSync(stream, JSON.stringify(event) + '\n'))
      const { pid, ready, events } = fx[role]
      streams[role] = events
      windows[role] = { pid, title, hwnd: ready.windowHwnd, windowId: String(ready.windowHwnd) }
    }
    trackFixtures(roles.map(role => ({ ProcessId: windows[role].pid, ExecutablePath: exe })))
    const app = new RegExp('^' + RegExp.escape(exe) + '$', 'i')
    for (const role of roles) {
      const w = windows[role]
      await recheck(w.pid)
      check(0)
      const info = await run(selectWindow({ app, title: w.title }), 'Select fixture ' + role)
      assert.ok(info.title === w.title && info.windowId === w.windowId && info.isOnScreen === true)
      await cua.run('globalThis.lab05' + role + ' = globalThis.fx;', 'Retain fixture ' + role)
    }
    await observe(before, 0)
    await recheck(windows.B.pid)
    check(0)
    assert.deepEqual(cua.elicitations.map(e => e.result), [{ action: 'accept', content: { decision: 'Allow for this session' } }])
    const request = row.request = { id, hostPid: receipt.provider.host.pid, backendRevision: mode.backendRevision,
      archive: receipt.archive, appHandle: before.B.appHandle, windows, issuedAt: Date.now() }
    assert.ok(!existsSync(file('result.json')))
    writeFileSync(file('request.json'), JSON.stringify(request), { flag: 'wx' })
    try {
      await cua.run(code, description, 45000)
    } finally {
      if (existsSync(file('result.json'))) row.result = JSON.parse(readFileSync(file('result.json'), 'utf8'))
    }
    assert.equal(row.result?.report?.outcome, 'verified-completed')
    assert.ok(row.result.report.guardDisarmed && row.result.report.guardHookCoverageOk)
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
