// 探查工具：打开表单靶子，打印浏览器在 cua 里的应用条目、窗口信息、控件树开头和授权请求。用法：node harness/explore.mjs [字段数]
import { startFormFixture } from '../fixtures/web/server.mjs'
import { openAppWindow } from './browser.mjs'
import { connectCua } from './dsh-mcp.mjs'

setTimeout(() => { console.log('WATCHDOG: exiting after 180 s'); process.exit(2) }, 180_000).unref()
const fields = Number(process.argv[2] ?? 3)
const fixture = await startFormFixture({ fields })
const browser = await openAppWindow(fixture.url)
const t0 = performance.now()
const cua = await connectCua({ allowApps: [/edge/i] })
console.log(`connect ${Math.round(performance.now() - t0)} ms`)
try {
  const apps = await cua.run("inspect(JSON.stringify((await cua.listApps()).filter(a => /edge/i.test(JSON.stringify(a)))))", 'List browser apps')
  console.log('APPS', apps.text, `(${Math.round(apps.ms)} ms)`)
  const program = [
    `const TITLE = ${JSON.stringify(fixture.title)};`,
    'const deadline = Date.now() + 20000; let found;',
    'while (!found && Date.now() < deadline) {',
    '  for (const a of await cua.listApps()) {',
    '    if (!/edge/i.test(JSON.stringify(a))) continue;',
    '    const app = await cua.getApp(a.id);',
    '    const w = (await app.getWindows()).find(x => x.title.includes(TITLE));',
    '    if (w) { found = { app, win: await app.getWindow(w.windowId), info: w }; break; }',
    '  }',
    '  if (!found) await new Promise(r => setTimeout(r, 300));',
    '}',
    'globalThis.fx = found;',
    'inspect(JSON.stringify(found?.info ?? null));',
    'const t = performance.now(); const tree = await found.win.getAccessibilityTree(); const ms = performance.now() - t;',
    'inspect(`tree ${tree.length} chars, ${tree.split("\\n").length} lines, ${Math.round(ms)} ms`);',
    'inspect(tree.split("\\n").slice(0, 70).join("\\n"));',
  ].join('\n')
  const win = await cua.run(program, 'Select fixture window and read tree')
  console.log(win.text, `(${Math.round(win.ms)} ms)`)
} catch (e) {
  console.log('ERROR', e.message)
} finally {
  console.log('ELICITATIONS', JSON.stringify(cua.elicitations, null, 1).slice(0, 3000))
  await cua.close().catch(e => console.log('close cua', e.message))
  await browser.close().catch(e => console.log('close browser', e.message))
  await fixture.close().catch(e => console.log('close fixture', e.message))
}
process.exit(0)
