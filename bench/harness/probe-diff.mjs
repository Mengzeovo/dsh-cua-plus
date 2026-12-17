// 看 showDiff 读树的输出格式：按下“开始”后连续读，打印每次读到的内容。用法：node harness/probe-diff.mjs
import { startDynamicFixture } from '../fixtures/web/server.mjs'
import { openFixtureWindow } from './fixture-window.mjs'
import { connectCua } from './dsh-mcp.mjs'

setTimeout(() => { console.log('WATCHDOG'); process.exit(2) }, 180_000).unref()
const cua = await connectCua({ allowApps: [/edge/i] })
const { fixture, browser } = await openFixtureWindow(cua, () => startDynamicFixture({ delayMs: 800 }), { role: 'Button', automationId: 'start' })
try {
  const prog = [
    'const first = await fx.win.getAccessibilityTree({ showDiff: true });',
    "const startId = fx.findControl(first, { role: 'Button', automationId: 'start' });",
    'inspect("FIRST (" + first.split("\\n").length + " lines):\\n" + first.split("\\n").slice(0, 3).join("\\n"));',
    'await fx.win.invoke(startId);',
    'const t0 = performance.now();',
    'for (let i = 0; i < 12; i++) {',
    '  const t = performance.now(); const d = await fx.win.getAccessibilityTree({ showDiff: true }); const ms = Math.round(performance.now() - t);',
    '  inspect(`--- read ${i} at ${Math.round(t - t0)} ms took ${ms} ms, ${d.length} chars:\\n` + d.slice(0, 700));',
    '  if (d.includes("confirm")) break;',
    '  await new Promise(r => setTimeout(r, 150));',
    '}',
  ].join('\n')
  console.log((await cua.run(prog, 'Probe diff format')).text)
  console.log('PAGE', JSON.stringify(fixture.state))
} catch (e) { console.log('ERROR', e.message.slice(0, 600)) }
await cua.close().catch(() => {}); await browser.close().catch(() => {}); await fixture.close().catch(() => {})
process.exit(0)
