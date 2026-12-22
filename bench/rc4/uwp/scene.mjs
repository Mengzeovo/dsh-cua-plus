// Guest-only observation stage. NOT a command, deployment tool or full acceptance verdict.
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { checkGuest, checkObservation, checkInterval, checkSource } from './guard.mjs'

// target is supplied by a future, separately approved package adapter, never by CLI arguments.
export async function observe({ cua, id, receipt, recheck, target }) {
  const subject = checkGuest({ id, receipt, target }, { env: process.env, argv: process.argv, scene: import.meta.filename })
  const measured = { build: receipt.build, probe: receipt.resolveBuild }
  checkSource(measured)
  assert.equal(measured.build.driverRevision, receipt.revision)
  assert.equal(typeof target.probe, 'function')
  const { startNativeFixture, nativeFixtureExe } = await import('../../harness/native-fixture.mjs')
  const { selectWindow } = await import('../../harness/programs.mjs')
  const first = result => JSON.parse(result.text.split('\n')[0])
  const p = receipt.uwp = { subject, explicit: 'not-triggered' }
  await recheck()
  const fixture = await startNativeFixture({ mode: 'forms' })
  try {
    const verify = () => recheck(fixture.pid)
    const call = async (program, label) => {
      await verify()
      return cua.run(program, label)
    }
    const form = p.form = { title: fixture.title, pid: fixture.pid, events: fixture.events }
    const app = new RegExp('^' + RegExp.escape(nativeFixtureExe) + '$', 'i')
    const window = first(await call(selectWindow({ app, title: form.title }), 'Select the control form'))
    assert.equal(window.title, form.title)
    form.windows = first(await call('inspect(JSON.stringify(await fx.app.getWindows()))', 'List control windows'))
    form.selected = window.windowId
    form.tree = (await call('inspect(await fx.win.getAccessibilityTree())', 'Read the control form')).text
    // Windows UIA/TSF emits a one-time synthetic WM_KEYUP (VK=0xB9) on the first WinForms tree read
    // in a fresh helper process (observed identically on built-in 0.3.0-rc.4). Wait >2000 ms for the
    // desktop idle clock to settle without weakening checkDesktop or retrying.
    await delay(2500)

    // Only the exact, already running per-run package. Never try another selector.
    p.appId = first(await call([
      `const hits = (await cua.listApps()).filter(x => x.isRunning && x.id === ${JSON.stringify(subject.aumid)})`,
      'if (hits.length !== 1) throw new Error("missing unique test application")',
      'globalThis.uwpApp = await cua.getApp(hits[0].id)',
      'inspect(JSON.stringify(hits[0].id))',
    ].join('\n'), 'Select the running UWP fixture'))
    assert.equal(p.appId, subject.aumid)
    p.grants = cua.elicitations.map(e => e.result.action)
    assert.deepEqual(p.grants, ['accept', 'accept'])
    // Observe the app-created secondary view; do not create or reparent an HWND here.
    await target.waitForSecondary()
    await verify()
    p.frame = await target.sample('frame')
    assert.equal(p.frame.title, `UWP ${id}`)
    // An independent process identifies its own target; no HWND ever enters the public program.
    const native = p.native = {}
    native.armed = await target.probe('watch')
    assert.equal(native.armed.exe, measured.probe.exe)
    await verify()
    const interval = p.interval = {}
    interval.before = await target.sample('core')
    interval.begin = Date.now()
    const result = await cua.run('inspect(JSON.stringify(await uwpApp.getWindows()))', 'Enumerate during the live CoreWindow interval')
    interval.end = Date.now()
    p.windows = first(result)
    await verify()
    native.resolved = await target.probe('resolve')
    interval.after = await target.sample('core')
    native.ended = await target.probe('finish')
    p.lifecycle = await target.readLog()
    checkInterval(interval, subject)
    assert.equal(p.windows.length, 1)
    assert.equal(p.windows[0].title, p.frame.title)
    assert.equal(p.windows[0].windowId, p.frame.hwnd)
    // Select only the retained frame, using its freshly issued ID verbatim inside the CUA program.
    const observed = first(await call([
      'const windows = await uwpApp.getWindows()',
      `if (windows.length !== 1 || windows[0].title !== ${JSON.stringify(p.frame.title)} ||`,
      `    windows[0].windowId !== ${JSON.stringify(p.windows[0].windowId)}) throw new Error("frame changed")`,
      'const frame = await uwpApp.getWindow(windows[0].windowId)',
      'inspect(JSON.stringify({ selected: frame.windowId, tree: await frame.getAccessibilityTree() }))',
    ].join('\n'), 'Observe the retained application frame'))
    p.selected = observed.selected
    p.tree = observed.tree
    assert.deepEqual(cua.elicitations.map(e => e.result.action), p.grants)
    p.layers = checkObservation(p, subject, measured)
  } finally {
    await fixture.close()
  }
}
