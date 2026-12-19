import assert from 'node:assert/strict'
import { constants, copyFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { root } from '../../harness/paths.mjs'
import { startNativeFixture, nativeFixtureExe } from '../../harness/native-fixture.mjs'
import { selectWindow } from '../../harness/programs.mjs'
import { scenario } from '../host/scenarios.mjs'
import { checkSetup, evaluate, explicit, held, keys } from './guard.mjs'

export async function run({ cua, receipt, recheck }) {
  mkdirSync(join(root, 'fixtures/win'), { recursive: true })
  copyFileSync(join(import.meta.dirname, 'Fixture.cs'), join(root, 'fixtures/win/Fixture.cs'), constants.COPYFILE_EXCL)
  const fixture = await startNativeFixture({ mode: 'keyboard' })
  const { events, state, title, pid } = fixture
  const p = receipt.keyboard = { title, pid, events, actions: [] }
  const pairs = scenario(receipt.feature).pairs ? await import('./pairs.mjs') : null
  const images = receipt.images = {}
  async function call(code, label) {
    await recheck(pid)
    return cua.run(code, label)
  }
  async function observe(focus, name) {
    assert.equal(state.focus, focus)
    const cursor = events.length
    const shot = await call('inspect(await fx.win.getScreenshot())', 'Observe focus without traversing controls')
    const png = shot.content.filter(c => c.type === 'image')
    assert.equal(png.length, 1)
    assert.equal(png[0].mimeType, 'image/png')
    if (name) images[name] = png[0].data
    assert.equal(state.focus, focus)
    assert.ok(!events.slice(cursor).some(e => e.field === 'focus'), 'observation disturbed focus')
    return shot.text
  }
  async function action(label, expression, focus, expected, image) {
    const before = events.length
    const step = { label, before }
    p.actions.push(step)
    const result = await call(`inspect(JSON.stringify(await fx.win.${expression}))`, `Keyboard fixture: ${label}`)
    step.raw = result.text
    step.result = JSON.parse(result.text.split('\n')[0])
    assert.equal(step.result.dispatched, true)
    assert.notEqual(step.result.foregroundChanged, true)
    step.held = held(step.raw, p.window.windowId)
    if (expected) {
      // For explicit F8 up the recipient is the outcome, not a prerequisite.
      const message = label === 'f8 up' ? undefined : focus + ':' + expected
      if (message) await fixture.waitFor('key', message, 1800)
      else if (!state.key?.endsWith(':' + expected)) await fixture.waitFor('key', 'text1:' + expected, 1000)
      const received = keys(events.slice(before))
      assert.equal(received.length, 1, 'missing or duplicate message; stop before next action')
      assert.ok(message ? received[0] === message : received[0].endsWith(':' + expected))
    } else {
      assert.equal(await fixture.waitFor('click', focus), focus)
      assert.equal(await fixture.waitFor('focus', focus), focus)
    }
    await observe(focus, image)
    step.end = events.length
  }
  const click = field => action(field, `click(fx.controls.${field})`, field, null, field)
  const key = (name, direction, focus, expected, image) => action(`${name} ${direction}`,
    `sendKeyEvent('${name}', '${direction}')`, focus, expected, image)
  try {
    const app = new RegExp('^' + RegExp.escape(nativeFixtureExe) + '$', 'i')
    const selected = await call(selectWindow({ app, title }), 'Select this run’s two-field target')
    p.window = JSON.parse(selected.text.split('\n')[0])
    assert.equal(p.window.title, title)
    assert.equal(events.find(e => e.via === 'Shown').window, p.window.windowId)
    // Read only the two named hosts, not Edit.TextPattern.GetSelection, which can change focus.
    const tree = await call([
      'const tree = await fx.win.getAccessibilityTree({ maxDepth: 2 })',
      `fx.controls = Object.fromEntries(['text1','text2'].map(automationId => [automationId, fx.findControl(tree, { automationId: automationId + 'Target' })]))`,
      'inspect(tree)',
    ].join('\n'), 'Identify both fields on the selected window')
    p.tree = tree.text
    assert.ok(p.tree.includes(title) && p.tree.startsWith(`- [42/${p.window.windowId}] Window `))
    checkSetup(events)
    await click('text1')
    await key('f7', 'down', 'text1', '118:down:0')
    await key('f7', 'up', 'text1', '118:up:0')
    await key('f8', 'down', 'text1', '119:down:0')
    await click('text2')
    await key('f8', 'up', 'text2', '119:up:0', 'explicit')
    p.explicit = explicit(keys(events), p.actions.at(-1).held)
    await key('f9', 'down', 'text2', '120:down:0')
    await key('enter', 'down', 'text2', '13:down:0')
    await key('kp_enter', 'down', 'text2', '13:down:1')
    try {
      await call(`throw new Error('rc4_keyboard_cleanup_probe')`, 'Exercise failure cleanup of outstanding inputs')
    } catch (e) { p.failure = e.message }
    assert.match(p.failure, /Error: rc4_keyboard_cleanup_probe\b/)
    p.final = await observe('text2', 'after')
    if (pairs) await pairs.runPairs(p, call, observe)
    await recheck(pid)
  } finally { await fixture.close() }
  p.verdict = (pairs?.evaluatePairs ?? evaluate)(p)
}
