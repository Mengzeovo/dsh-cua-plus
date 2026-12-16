// 复现“页面内容偶尔不进控件树”：反复开表单页，记录每次首个输入框出现前读了几次树、每次读到什么。用法：node harness/probe-content.mjs [轮数]
import { startFormFixture } from '../fixtures/web/server.mjs'
import { openAppWindow } from './browser.mjs'
import { connectCua } from './dsh-mcp.mjs'
import { selectWindow } from './programs.mjs'

setTimeout(() => { console.log('WATCHDOG'); process.exit(2) }, 600_000).unref()
const rounds = Number(process.argv[2] ?? 6)
const cua = await connectCua({ allowApps: [/edge/i] })
for (let r = 0; r < rounds; r++) {
  const fixture = await startFormFixture({ fields: 3 })
  const browser = await openAppWindow(fixture.url)
  try {
    await cua.run(selectWindow({ app: /edge/i, title: fixture.title }), 'Select fixture window')
    const probe = [
      'const rows = []; const t0 = performance.now();',
      'for (let i = 0; i < 25; i++) {',
      '  const tree = await fx.win.getAccessibilityTree();',
      '  const lines = tree.split("\\n");',
      '  const doc = lines.find(l => / Document /.test(l)) ?? "";',
      '  const has = tree.includes("automationId=\\"field-1\\"");',
      '  rows.push({ i, at: Math.round(performance.now() - t0), lines: lines.length, has, doc: doc.trim().slice(0, 90) });',
      '  if (has) break;',
      '  await new Promise(r => setTimeout(r, 400));',
      '}',
      'const info = (await fx.app.getWindows()).map(w => ({ id: w.windowId, title: w.title, onScreen: w.isOnScreen, b: w.bounds }));',
      'inspect(JSON.stringify({ selected: fx.info.windowId, windows: info, rows: rows.length > 4 ? [rows[0], rows[1], rows.at(-1)] : rows }));',
    ].join('\n')
    const out = await cua.run(probe, 'Probe content arrival')
    console.log(`round ${r}:`, out.text.split('\n').find(l => l.startsWith('{')))
  } catch (e) { console.log(`round ${r} ERROR`, e.message.slice(0, 300)) }
  await browser.close().catch(() => {}); await fixture.close().catch(() => {})
}
await cua.close().catch(() => {})
process.exit(0)
