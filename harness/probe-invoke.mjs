// 反复 invoke 同一个按钮，记录每次的开始时间（Unix 毫秒）和耗时，用来和 idle-sampler 的键鼠空闲时间对照。
// 用法：node harness/probe-invoke.mjs <输出文件> [次数]
import { writeFileSync } from 'node:fs'
import { startListFixture } from '../fixtures/web/server.mjs'
import { openFixtureWindow } from './fixture-window.mjs'
import { connectCua } from './dsh-mcp.mjs'

setTimeout(() => { console.log('WATCHDOG'); process.exit(2) }, 300_000).unref()
const [out, n = '15'] = process.argv.slice(2)
const cua = await connectCua({ allowApps: [/edge/i] })
const { fixture, browser } = await openFixtureWindow(cua, () => startListFixture({ items: 10 }), { role: 'Button', automationId: 'item-1' })
try {
  const prog = [
    "const tree = await fx.win.getAccessibilityTree(); const id = fx.findControl(tree, { role: 'Button', automationId: 'item-1' });",
    'const rows = [];',
    `for (let i = 0; i < ${Number(n)}; i++) {`,
    '  const at = Date.now(); const t = performance.now(); await fx.win.invoke(id); rows.push({ at, ms: Math.round(performance.now() - t) });',
    '  await new Promise(r => setTimeout(r, 300));',
    '}',
    'inspect(JSON.stringify(rows));',
  ].join('\n')
  const rows = JSON.parse((await cua.run(prog, 'Repeated invoke', 120_000)).text.split('\n').find(l => l.startsWith('[')))
  writeFileSync(out, JSON.stringify(rows))
  console.log(JSON.stringify(rows.map(r => r.ms)))
} catch (e) { console.log('ERROR', e.message.slice(0, 300)) }
await cua.close().catch(() => {}); await browser.close().catch(() => {}); await fixture.close().catch(() => {})
process.exit(0)
