// 验证假设：靶子窗口被别的窗口盖住后，页面的动态变化是否还能被读到。分别测“不加/加 Chromium 防节流参数”。
// 用法：node harness/probe-occluded-update.mjs
import { setTimeout as delay } from 'node:timers/promises'
import { startDynamicFixture, startFormFixture } from '../fixtures/web/server.mjs'
import { openAppWindow } from './browser.mjs'
import { connectCua } from './dsh-mcp.mjs'
import { selectWindow, waitAndPress } from './programs.mjs'

setTimeout(() => { console.log('WATCHDOG'); process.exit(2) }, 600_000).unref()
const cua = await connectCua({ allowApps: [/edge/i] })
for (const [covered, noBackgrounding] of [[false, false], [true, false], [true, true]]) {
  const a = await startDynamicFixture({ delayMs: 3000 })
  const winA = await openAppWindow(a.url, { position: { x: 0, y: 0 }, noBackgrounding })
  let b, winB
  try {
    await cua.run(selectWindow({ app: /127\.0\.0\.1_/, title: a.title }), 'Select A')
    await cua.run("await fx.waitControl({ role: 'Button', automationId: 'start' }, { timeoutMs: 15000 });", 'Wait A content')
    if (covered) {
      b = await startFormFixture({ fields: 3 })
      winB = await openAppWindow(b.url, { position: { x: 0, y: 0 }, width: 1000, height: 1100 })
      await delay(3000)
    }
    let outcome
    try {
      const out = await cua.run(waitAndPress({ start: 'start', target: 'confirm', strategy: 'full', timeoutMs: 12_000 }), 'Wait and press')
      outcome = out.text.split('\n').find(l => l.startsWith('{'))
    } catch (e) { outcome = 'ERROR ' + e.message.slice(0, 120) }
    await delay(500)
    console.log(JSON.stringify({ covered, noBackgrounding }), '→', outcome, '| page:', JSON.stringify(a.state))
  } catch (e) { console.log('SETUP ERROR', e.message.slice(0, 200)) }
  await winB?.close().catch(() => {}); await b?.close().catch(() => {})
  await winA.close().catch(() => {}); await a.close().catch(() => {})
}
await cua.close().catch(() => {})
process.exit(0)
