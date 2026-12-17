// 看下拉框展开后列表项在控件树里的样子。用法：node harness/probe-combo.mjs <wpf|forms-dpi>
import { startNativeFixture } from './native-fixture.mjs'
import { openFixtureWindow } from './fixture-window.mjs'
import { connectCua } from './dsh-mcp.mjs'

setTimeout(() => { console.log('WATCHDOG'); process.exit(2) }, 120_000).unref()
const mode = process.argv[2] ?? 'wpf'
const cua = await connectCua({ allowApps: [/dsh-cua-fixture/i] })
const { fixture } = await openFixtureWindow(cua, () => startNativeFixture({ mode }), { automationId: 'text1' }, { app: /dsh-cua-fixture\.exe$/i })
try {
  const out = await cua.run([
    "const tree = await fx.win.getAccessibilityTree(); const combo = fx.findControl(tree, { automationId: 'combo1' });",
    "await fx.win.performAction(combo, 'ExpandCollapse.Expand'); await new Promise(r => setTimeout(r, 300));",
    'const open = await fx.win.getAccessibilityTree({ includeMenus: true });',
    "inspect(open.split('\\n').filter(l => /乙|ListItem|List |Popup|Window/.test(l)).map(l => l.slice(0, 200)).join('\\n'));",
    "try { await fx.win.performAction(combo, 'ExpandCollapse.Collapse'); } catch {}",
  ].join('\n'), 'Probe combo items')
  console.log(out.text)
} catch (e) { console.log('ERROR', e.message.slice(0, 400)) }
await cua.close().catch(() => {}); await fixture.close().catch(() => {})
process.exit(0)
