import assert from 'node:assert/strict'
import { constants, copyFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { root } from '../../harness/paths.mjs'
import { startNativeFixture, nativeFixtureExe } from '../../harness/native-fixture.mjs'
import { selectWindow } from '../../harness/programs.mjs'
import { evaluate, operations } from './guard.mjs'

export async function run({ cua, receipt, recheck, withPeer }) {
  assert.equal(process.env.COMPUTERNAME, 'DSH-CUA-WIN11')
  mkdirSync(join(root, 'fixtures/win'), { recursive: true })
  copyFileSync(join(import.meta.dirname, 'Fixture.cs'), join(root, 'fixtures/win/Fixture.cs'), constants.COPYFILE_EXCL)
  const matrix = ['partial-fixed', 'partial-candidate', 'partial-normal', 'v022-dispatch-probe', 'v022-normal'].includes(receipt.feature)
  const partial = receipt.feature === 'partial-key'
  const dispatch = partial || ['dispatch-fixed', 'dispatch-candidate', 'dispatch-business', 'partial-single'].includes(receipt.feature)
  const mixed = ['mouse-mixed', 'dispatch-mixed', 'partial-mixed', 'v022-mixed'].includes(receipt.feature)
  const fixture = await startNativeFixture({ mode: matrix ? 'gesture' : dispatch ? 'dispatch' : mixed ? 'mixed' : 'mouse' })
  const { pid, title, events } = fixture
  const p = receipt.mouse = { pid, title, events, steps: [] }
  const images = receipt.images = {}
  async function call(code, desc) {
    await recheck(pid)
    return cua.run(code, desc)
  }
  async function shot(name) {
    const result = await call('inspect(await fx.win.getScreenshot())', 'Observe the test pads and held inputs')
    const png = result.content.filter(c => c.type === 'image')
    assert.equal(png.length, 1)
    assert.equal(png[0].mimeType, 'image/png')
    if (name) images[name] = png[0].data
    return result.text
  }
  try {
    const app = new RegExp('^' + RegExp.escape(nativeFixtureExe) + '$', 'i')
    const selected = await call(selectWindow({ app, title }), 'Select the isolated test pads')
    p.window = JSON.parse(selected.text.split('\n')[0])
    assert.equal(p.window.title, title)
    assert.equal(p.window.windowId, events.find(e => e.via === 'Shown').window)
    p.tree = (await call('fx.tree = await fx.win.getAccessibilityTree(); inspect(fx.tree)', 'Locate both test pads')).text
    assert.ok(p.tree.includes(title) && ['origin', 'outside'].every(id => p.tree.includes(`automationId="${id}"`)))
    p.initial = await shot('before')
    if (dispatch || matrix) {
      const probe = matrix ? await import('../dispatch/matrix.mjs')
        : partial ? await import('../dispatch/partial.mjs') : await import('../dispatch/scene.mjs')
      await probe.run({ cua, fixture, recheck, withPeer, p, app, receipt })
      p.final = await shot('after')
      await recheck(pid)
      p.verdict = probe.evaluate(p, receipt.feature)
      return
    }
    if (mixed) {
      const { runMixed, evaluateMixed } = await import('./mixed.mjs')
      await runMixed({ cua, fixture, recheck, withPeer, p, app })
      p.final = await shot('after')
      await recheck(pid)
      p.verdict = evaluateMixed(p)
      return
    }
    for (const op of operations(receipt.feature)) {
      const step = { op, before: events.length }
      p.steps.push(step)
      const [kind, dir] = op.split(':')
      const method = dir ? `toggleMouse('${kind}', '${dir}')` : `mouseMove(fx.findControl(fx.tree, { automationId: '${kind}' }))`
      const code = [
        `try { inspect(JSON.stringify(await fx.win.${method})) }`,
        `catch (e) {`,
        `  const error = e.code ?? /INPUT_NOT_HELD/.exec(e.message)?.[0]`,
        `  if (error !== 'INPUT_NOT_HELD') throw e`,
        `  inspect(JSON.stringify({ error }))`,
        `}`,
      ].join('\n')
      step.raw = (await call(code, 'Capture: ' + op)).text
      const result = JSON.parse(step.raw.split('\n')[0])
      assert.notEqual(result.foregroundChanged, true)
      if (!dir) assert.equal(result.systemPointerMoved, false)
      step.observation = await shot()
      step.end = events.length
    }
    p.final = await shot('after')
    await recheck(pid)
  } finally { await fixture.close() }
  p.verdict = evaluate(p, receipt.feature)
}
