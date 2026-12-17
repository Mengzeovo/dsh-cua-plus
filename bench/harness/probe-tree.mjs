// 探查 Chromium 页面内容何时出现在控件树里，以及读树参数的影响。用法：node harness/probe-tree.mjs [字段数]
import { startFormFixture } from '../fixtures/web/server.mjs'
import { openAppWindow } from './browser.mjs'
import { connectCua } from './dsh-mcp.mjs'
import { selectWindow } from './programs.mjs'

setTimeout(() => { console.log('WATCHDOG'); process.exit(2) }, 180_000).unref()
const fixture = await startFormFixture({ fields: Number(process.argv[2] ?? 3) })
const browser = await openAppWindow(fixture.url)
const cua = await connectCua({ allowApps: [/edge/i] })
try {
  console.log((await cua.run(selectWindow({ app: /edge/i, title: fixture.title }), 'Select fixture window')).text)
  const probe = [
    'const rows = [];',
    'for (let i = 0; i < 8; i++) {',
    '  const t = performance.now(); const tree = await fx.win.getAccessibilityTree(); const ms = Math.round(performance.now() - t);',
    '  rows.push({ i, ms, lines: tree.split("\\n").length, hasField: tree.includes("字段 1") });',
    '  if (tree.includes("字段 1")) { globalThis.lastTree = tree; break; }',
    '  await new Promise(r => setTimeout(r, 500));',
    '}',
    'inspect(JSON.stringify(rows));',
    'const t2 = performance.now(); const deep = await fx.win.getAccessibilityTree({ maxDepth: 60, maxElements: 5000 });',
    'inspect(JSON.stringify({ deepMs: Math.round(performance.now() - t2), deepLines: deep.split("\\n").length, deepHasField: deep.includes("字段 1") }));',
    'const src = globalThis.lastTree ?? deep;',
    'inspect(src.split("\\n").filter(l => /字段|Edit|Document/.test(l)).slice(0, 20).join("\\n"));',
  ].join('\n')
  console.log((await cua.run(probe, 'Probe page content in tree')).text)
} catch (e) { console.log('ERROR', e.message) }
finally {
  await cua.close().catch(() => {}); await browser.close().catch(() => {}); await fixture.close().catch(() => {})
}
process.exit(0)
