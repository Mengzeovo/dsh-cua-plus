import assert from 'node:assert/strict'
import { startNativeFixture, nativeFixtureExe } from '../../harness/native-fixture.mjs'
import { selectWindow } from '../../harness/programs.mjs'
import { checkNative } from './guard.mjs'

// The only selector is this run's compiled fixture, not a process-name wildcard.
export async function smoke({ cua, id, receipt, recheck }) {
  const fixture = await startNativeFixture({ mode: 'forms-dpi' })
  const p = receipt.native = { title: fixture.title, pid: fixture.pid, events: fixture.events, actions: [] }
  const call = async (code, label) => {
    await recheck(fixture.pid)
    return cua.run(code, label)
  }
  const tree = async () => (await call('inspect(await fx.win.getAccessibilityTree())', 'Read the lab form')).text
  try {
    const app = new RegExp('^' + RegExp.escape(nativeFixtureExe) + '$', 'i')
    const selected = await call(selectWindow({ app, title: p.title }), 'Select only the run-specific fixture')
    p.window = JSON.parse(selected.text.split('\n')[0])
    assert.equal(p.window.title, p.title)
    p.before = await tree()
    assert.ok(p.before.includes(p.title) && p.before.includes('automationId="text1"') && !p.before.includes(id))
    for (const [control, method, expected] of [['text1', 'setValue', id], ['button1', 'invoke', '1']]) {
      const args = `fx.findControl(await fx.win.getAccessibilityTree(), { automationId: '${control}' })`
      const code = `inspect(JSON.stringify(await fx.win.${method}(${args}${method === 'setValue' ? `, '${id}'` : ''})))`
      const result = JSON.parse((await call(code, `${method} on ${control}`)).text.split('\n')[0])
      p.actions.push({ control, method, result })
      assert.equal(result.dispatched, true)
      assert.notEqual(result.foregroundChanged, true)
      assert.equal(await fixture.waitFor(control, expected), expected)
    }
    p.after = await tree()
    const shot = await call('inspect(await fx.win.getScreenshot())', 'Verify the same form visually')
    const images = shot.content.filter(c => c.type === 'image')
    assert.equal(images.length, 1)
    assert.equal(images[0].mimeType, 'image/png')
    receipt.png = images[0].data
  } finally { await fixture.close() }
  checkNative(p, id)
}
