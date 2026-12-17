// 大页面内容偶发不进控件树：按列表行数比较页面内容能否进树。用法：node harness/probe-big.mjs [每种条件轮数] [行数,行数,…]
import { setTimeout as delay } from 'node:timers/promises'
import { startListFixture } from '../fixtures/web/server.mjs'
import { openAppWindow } from './browser.mjs'
import { connectCua } from './dsh-mcp.mjs'
import { selectWindow } from './programs.mjs'
import { externalFind } from './uia-external.mjs'

setTimeout(() => { console.log('WATCHDOG'); process.exit(2) }, 900_000).unref()
const rounds = Number(process.argv[2] ?? 4)
const cua = await connectCua({ allowApps: [/edge/i] })
const probe = [
  'const t0 = performance.now(); let reads = 0, has = false;',
  'while (performance.now() - t0 < 15000) {',
  '  const tree = await fx.win.getAccessibilityTree(); reads++;',
  '  if (tree.includes("automationId=\\"item-1\\"")) { has = true; break; }',
  '  await new Promise(r => setTimeout(r, 300));',
  '}',
  'inspect(JSON.stringify({ has, reads, ms: Math.round(performance.now() - t0) }));',
].join('\n')
const sizes = (process.argv[3] ?? '100,1000,3000').split(',').map(Number)
const tally = Object.fromEntries(sizes.map(n => [n, []]))
for (let r = 0; r < rounds; r++) {
  for (const condition of sizes) {
    const fixture = await startListFixture({ items: condition })
    const browser = await openAppWindow(fixture.url)
    try {
      await cua.run(selectWindow({ app: /127\.0\.0\.1_/, title: fixture.title }), 'Select window')
      const out = JSON.parse((await cua.run(probe, 'Probe content')).text.split('\n').find(l => l.startsWith('{')))
      tally[condition].push(out)
      // 页面内容没进 DSH 读到的树时，立刻用另一个 UIA 客户端看同一个窗口；然后让 DSH 再读一次。
      let external, after
      if (!out.has) {
        const hwnd = JSON.parse((await cua.run('inspect(JSON.stringify(fx.info.windowId))', 'window id')).text.split('\n')[0])
        external = externalFind(hwnd, 'item-1')
        after = JSON.parse((await cua.run(probe.replace('15000', '3000'), 'Probe again')).text.split('\n').find(l => l.startsWith('{')))
      }
      console.log(String(condition).padEnd(6), JSON.stringify(out), external ? 'external=' + JSON.stringify(external) + ' dshAgain=' + JSON.stringify(after) : '')
    } catch (e) { console.log(condition, 'ERROR', e.message.slice(0, 200)) }
    await browser.close().catch(() => {}); await fixture.close().catch(() => {})
  }
}
for (const [k, v] of Object.entries(tally)) console.log(k, `content ${v.filter(x => x.has).length}/${v.length}`)
await cua.close().catch(() => {})
process.exit(0)