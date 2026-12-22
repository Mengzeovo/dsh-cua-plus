// Guest-only. The isolated host owns provisioning, capability/permission checks and both clients.
import assert from 'node:assert/strict'
import { constants, copyFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { root } from '../../harness/paths.mjs'
import { startNativeFixture, nativeFixtureExe } from '../../harness/native-fixture.mjs'
import { selectWindow } from '../../harness/programs.mjs'
import { checkSetup, held } from './guard.mjs'
import { evaluateRecipient } from './recipient-guard.mjs'

const firstLine = text => JSON.parse(text.split('\n')[0])

export async function runRecipient({ cua, withPeer, recheck, receipt }) {
  assert.equal(process.env.COMPUTERNAME, 'DSH-CUA-WIN11')
  assert.equal(typeof withPeer, 'function')
  await recheck()
  mkdirSync(join(root, 'fixtures/win'), { recursive: true })
  copyFileSync(join(import.meta.dirname, 'RecipientFixture.cs'), join(root, 'fixtures/win/Fixture.cs'), constants.COPYFILE_EXCL)
  const fixture = await startNativeFixture({ mode: 'recipient' })
  const { pid, events, title } = fixture
  const p = receipt.recipient = { pid, title, events, cases: [] }
  const images = receipt.images = {}
  async function call(client, code, label) {
    await recheck(pid)
    return client.run(code, label)
  }
  async function select(client) {
    const app = new RegExp('^' + RegExp.escape(nativeFixtureExe) + '$', 'i')
    const selected = await call(client, selectWindow({ app, title }), 'Select this run’s recipient fixture')
    const window = firstLine(selected.text)
    assert.equal(window.title, title)
    assert.equal(window.windowId, events.find(e => e.via === 'Shown').window)
    const handle = await call(client, 'inspect(JSON.stringify(fx.app.appHandle))', 'Check the selected application')
    return { window, handle: firstLine(handle.text) }
  }
  async function shot(name) {
    const before = events.length
    const result = await call(cua, 'inspect(await fx.win.getScreenshot())', 'Check focus without reading edit selection')
    const png = result.content.filter(c => c.type === 'image')
    assert.equal(png.length, 1)
    assert.equal(png[0].mimeType, 'image/png')
    if (name) images[name] = png[0].data
    assert.ok(!events.slice(before).some(e => e.field === 'focus'), 'observation disturbed focus')
    return result.text
  }
  async function probe(name, operations, peer) {
    const c = { name, actions: [] }
    p.cases.push(c)
    for (const [index, op] of operations.entries()) {
      const step = { op, before: events.length }
      c.actions.push(step)
      const client = op === 'peerUp' ? peer : cua
      let code
      if (['down', 'up', 'peerUp', 'otherUp'].includes(op)) {
        const win = op === 'otherUp' ? 'fx.other' : 'fx.win'
        // Catch expected rejections inside this program so that cleanup cannot mask the remaining debt.
        code = [
          `try { inspect(JSON.stringify(await ${win}.sendKeyEvent('f8', '${op === 'down' ? 'down' : 'up'}'))) }`,
          `catch (e) {`,
          `  const error = e.code ?? /(?:INPUT_NOT_HELD|WINDOW_CHANGED)/.exec(e.message)?.[0]`,
          `  if (!['INPUT_NOT_HELD', 'WINDOW_CHANGED'].includes(error)) throw e`,
          `  inspect(JSON.stringify({ error }))`,
          `}`,
        ].join('\n')
      } else if (op === 'type') {
        code = `inspect(JSON.stringify(await fx.win.typeText('k4')))`
      } else {
        const edit = op === 'text1' || op === 'text2'
        const target = edit ? op + 'Target' : op
        const before = events.length
        const tree = await call(cua, [
          'fx.shallow = await fx.win.getAccessibilityTree({ maxDepth: 2 })',
          `fx.target = fx.findControl(fx.shallow, { automationId: '${target}' })`,
          'inspect(fx.shallow)',
        ].join('\n'), `Identify ${target}`)
        step.tree = tree.text
        assert.ok(step.tree.startsWith(`- [42/${p.window.windowId}] Window `) && step.tree.includes(title))
        assert.equal(events.length, before, 'tree observation disturbed the target')
        code = `inspect(JSON.stringify(await fx.win.${edit ? 'click' : 'invoke'}(fx.target)))`
      }
      step.raw = (await call(client, code, `Recipient ${name}: ${op}`)).text
      const result = firstLine(step.raw)
      assert.notEqual(result.foregroundChanged, true)
      if (op === 'down' || step.tree) assert.equal(result.dispatched, true)
      if (step.tree) {
        const field = op.startsWith('text') ? 'focus' : 'action'
        assert.equal(await fixture.waitFor(field, op), op)
      }
      if (op === 'type') assert.equal(await fixture.waitFor('text2', 'k4'), 'k4')
      step.observedAt = events.length
      step.observation = await shot(name === 'typing' ? `typing-${index}` : undefined)
      step.end = events.length
      if (step.tree) assert.ok(events.slice(step.before).some(e => e.via === 'MouseDown' || e.via === 'Click'))
      if (op === 'down') assert.ok(events.slice(step.before).some(e => e.via === 'WindowMessage' && e.value.endsWith(':119:down:0')))
    }
    try {
      await call(cua, `throw new Error('rc4_recipient_cleanup_probe')`, `Verify ${name} cleanup`)
    } catch (e) { c.failure = e.message }
    assert.match(c.failure, /Error: rc4_recipient_cleanup_probe\b/)
    c.final = await shot(name)
    c.end = events.length
    assert.deepEqual(held(c.final, p.window.windowId), [], 'unresolved debt after cleanup')
  }
  try {
    const owner = await select(cua)
    p.window = owner.window
    p.app = owner.handle
    const siblingTitle = events.find(e => e.via === 'Sibling').value
    const sibling = await call(cua, [
      `const other = (await fx.app.getWindows()).find(w => w.title === ${JSON.stringify(siblingTitle)})`,
      'fx.other = await fx.app.getWindow(other.windowId)',
      'inspect(JSON.stringify(other))',
    ].join('\n'), 'Identify the sibling without activating it')
    p.sibling = firstLine(sibling.text)
    assert.equal(p.sibling.windowId, events.find(e => e.via === 'Sibling').window)
    checkSetup(events)
    await probe('typing', ['text1', 'down', 'text2', 'up', 'type'])
    await probe('repeated', ['text1', 'down', 'down', 'up', 'up'])
    const pair = ['text1', 'down', 'text2', 'down', 'text1']
    await probe('lifo', [...pair, 'up', 'up'])
    await withPeer(pid, async peer => {
      const { window: { title, windowId }, handle } = await select(peer)
      assert.notEqual(handle, p.app)
      p.peerApp = handle
      p.peerWindow = { title, windowId }
      await probe('peer', ['text1', 'down', 'peerUp', 'up'], peer)
    })
    for (const op of ['destroy', 'rebuild', 'move']) {
      await probe(op, [...pair, op, 'text1', 'up', 'up', ...(op === 'destroy' ? ['restore'] : [])])
    }
    await probe('window', ['text1', 'down', 'otherUp', 'up'])
    await probe('reuse', ['text1', 'down', 'up'])
    await recheck(pid)
  } finally { await fixture.close() }
  p.verdict = evaluateRecipient(p)
}
