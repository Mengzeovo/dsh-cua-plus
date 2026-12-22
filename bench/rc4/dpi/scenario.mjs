// Guest-only entry. The shared host owns authorization, process/hash checks and both cleanup receipts.
import assert from 'node:assert/strict'
import { constants, copyFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { root } from '../../harness/paths.mjs'
import { startNativeFixture, nativeFixtureExe } from '../../harness/native-fixture.mjs'
import { selectWindow } from '../../harness/programs.mjs'
import { analyzeDpi, checkDrag, checkScreens, checkChange, locate, sizes, drags } from './guard.mjs'

const parse = run => JSON.parse(run.text.split('\n')[0])
const selected = 'inspect(JSON.stringify((await fx.app.getWindows()).find(w => w.windowId === fx.win.windowId)))'
const capture = [
  'const start = Date.now(); const img = await fx.win.getScreenshot();',
  'inspect(JSON.stringify({ start, end: Date.now(), width: img.width, height: img.height })); inspect(img)',
].join('\n')
function negative(operation) {
  return [
    'const attempt = { start: Date.now() };',
    `try { const r = await fx.win.${operation}; attempt.result = { dispatched: r.dispatched, width: r.width, height: r.height } }`,
    'catch (e) { attempt.error = String(e) }',
    'attempt.end = Date.now(); inspect(JSON.stringify(attempt))',
  ].join('\n')
}
function assertAction(result) {
  assert.equal(result.dispatched, true)
  assert.notEqual(result.foregroundChanged, true)
}

export async function run({ cua, id, receipt, recheck }) {
  assert.equal(receipt.machine, 'DSH-CUA-WIN11')
  assert.ok(['plus-dpi', 'v022-dpi'].includes(receipt.feature))
  assert.equal(receipt.id, id)
  // The shared guest verified scratch against LOCALAPPDATA before isolating the offline link environment.
  assert.equal(root, join(receipt.scratch, 'bench'))
  assert.equal(process.env.LOCALAPPDATA, join(receipt.scratch, 'home/local'))
  for (const method of ['click','drag','invoke','screenshot']) assert.ok(receipt.samples.at(-1).methods.includes(method))
  mkdirSync(join(root, 'fixtures/win'), { recursive: true })
  copyFileSync(join(import.meta.dirname, 'Fixture.cs'), join(root, 'fixtures/win/Fixture.cs'), constants.COPYFILE_EXCL)
  const windows = []
  receipt.dpi = { id, windows }
  const app = new RegExp('^' + RegExp.escape(nativeFixtureExe) + '$', 'i')

  async function scene(mode, width, height) {
    await recheck()
    const fixture = await startNativeFixture({ mode, size: { width, height } })
    const { title, pid, events } = fixture
    const p = { pid, events, shots: [] }
    windows.push(p)
    async function call(code, label) {
      await recheck(pid)
      return cua.run(code, label)
    }
    async function shot() {
      const result = await call(capture, 'Capture the test canvas')
      const images = result.content.filter(c => c.type === 'image')
      const image = { ...parse(result), count: images.length, mime: images[0]?.mimeType, png: images[0]?.data }
      p.shots.push(image)
      return locate(image)
    }
    async function click(point) {
      const code = `inspect(JSON.stringify(await fx.win.click(${JSON.stringify(point)})))`
      p.click = { point, result: parse(await call(code, 'Click the decoded target in screenshot pixels')) }
      assertAction(p.click.result)
      assert.equal(await fixture.waitFor('hit', '1'), '1')
    }
    try {
      p.before = parse(await call(selectWindow({ app, title }), 'Select only the current DPI fixture'))
      assert.equal(p.before.title, title)
      assert.equal(p.before.windowId, fixture.state.frame.split(',')[0])
      p.tree = (await call('inspect(await fx.win.getAccessibilityTree())', 'Verify the fixture canvas')).text
      assert.ok(p.tree.includes(title) && p.tree.includes('automationId="canvas1"'))
      if (mode === 'forms-dpi') {
        assert.ok(p.tree.includes('automationId="text1"'))
        for (let i = 0; i < 5; i++) await shot()
      } else if (mode === 'drag') {
        p.drags = []
        for (const [from, to] of drags) {
          await shot()
          const code = `inspect(JSON.stringify(await fx.win.drag(${JSON.stringify(from)}, ${JSON.stringify(to)}, { relative: true })))`
          const result = parse(await call(code, 'Drag the canvas by window thousandths'))
          p.drags.push({ from, to, result })
          assertAction(result)
        }
      } else if (mode === 'dpi-change') {
        const old = await shot()
        const resize = `fx.findControl(await fx.win.getAccessibilityTree(), { automationId: 'resize' })`
        p.invoke = parse(await call(`inspect(JSON.stringify(await fx.win.invoke(${resize})))`, 'Start the fixture resize animation'))
        assertAction(p.invoke)
        assert.equal(await fixture.waitFor('invoke', 'resize'), 'resize')
        p.capture = parse(await call(negative('getScreenshot()'), 'Verify refusal during a real resize'))
        assert.match(p.capture.error, /WINDOW_CHANGED.*changed during capture/i)
        assert.ok(await fixture.waitForField('settled', 20000))
        // No listing or observation here: the old pixel request must hit the native geometry guard.
        p.stale = { point: old, ...parse(await call(negative(`click(${JSON.stringify(old)})`), 'Check rejection of pre-resize pixels')) }
        assert.match(p.stale.error, /WINDOW_CHANGED.*before input/i)
        assert.equal(events.at(-1).field, 'settled')
        await click(await shot())
      } else {
        const point = await shot()
        const s = p.shots[0], b = p.before.bounds
        if (s.width !== b.width || s.height !== b.height) await click(point)
      }
      p.after = parse(await call(selected, 'Confirm fixture identity and final visible bounds'))
      return p
    } finally { await fixture.close() }
  }

  for (const size of sizes) await scene('forms-dpi', ...size)
  checkScreens(windows)
  checkDrag(await scene('drag', 800, 600))
  checkChange(await scene('dpi-change', 1100, 740))
  assert.ok(receipt.environment.scalePercent > 100, 'no high DPI display')
  // Cross even/odd logical widths and heights at the existing scale. Preserve equal-size controls.
  for (const [w,h] of [[721,499],[722,499],[721,500],[722,500]]) {
    const p = await scene('dpi-legacy', w, h)
    if (p.click) break
    assert.deepEqual(p.before, p.after)
  }
  receipt.dpi.parts = analyzeDpi(receipt)
}
