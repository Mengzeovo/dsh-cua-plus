// 网页控件页上 setValue 为什么没生效：直接设值、先按按钮再设值，各看一次页面上报的事件。用法：node harness/probe-setvalue.mjs
import { setTimeout as delay } from 'node:timers/promises'
import { startControlsFixture } from '../fixtures/web/server.mjs'
import { openFixtureWindow } from './fixture-window.mjs'
import { connectCua } from './dsh-mcp.mjs'

setTimeout(() => { console.log('WATCHDOG'); process.exit(2) }, 120_000).unref()
const cua = await connectCua({ allowApps: [/edge/i] })
const { fixture, browser } = await openFixtureWindow(cua, () => startControlsFixture(), { automationId: 'text1' })
try {
  for (const [label, pre] of [['直接 setValue', ''], ['先 invoke 按钮再 setValue', "await fx.win.invoke(fx.findControl(tree, { automationId: 'button1' }));"]]) {
    const n = fixture.events.length
    const out = await cua.run([
      'const tree = await fx.win.getAccessibilityTree();',
      pre,
      "const id = fx.findControl(tree, { automationId: 'text1' });",
      "const line = tree.split('\\n').find(l => l.includes('[' + id + ']'));",
      `const r = await fx.win.setValue(id, ${JSON.stringify(label)});`,
      'const after = await fx.win.getAccessibilityTree();',
      "inspect(JSON.stringify({ line: line.trim().slice(0, 160), result: r, afterLine: after.split('\\n').find(l => l.includes('automationId=\"text1\"'))?.trim().slice(0, 160) }));",
    ].join('\n'), label)
    await delay(1500)
    console.log(label, out.text.split('\n')[0])
    console.log('  page events:', JSON.stringify(fixture.events.slice(n).map(e => [e.field, e.value, e.via])))
  }
} catch (e) { console.log('ERROR', e.message.slice(0, 400)) }
await cua.close().catch(() => {}); await browser.close().catch(() => {}); await fixture.close().catch(() => {})
process.exit(0)
