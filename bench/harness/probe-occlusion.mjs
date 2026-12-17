// 验证假设：窗口被别的窗口完全盖住时，Chromium 页面内容是否不进控件树。用法：node harness/probe-occlusion.mjs [轮数]
import { setTimeout as delay } from 'node:timers/promises'
import { startFormFixture } from '../fixtures/web/server.mjs'
import { openAppWindow } from './browser.mjs'
import { connectCua } from './dsh-mcp.mjs'
import { selectWindow } from './programs.mjs'

setTimeout(() => { console.log('WATCHDOG'); process.exit(2) }, 600_000).unref()
const rounds = Number(process.argv[2] ?? 3)
const cua = await connectCua({ allowApps: [/edge/i] })
const probe = [
  'const rows = []; const t0 = performance.now();',
  'for (let i = 0; i < 12; i++) {',
  '  const tree = await fx.win.getAccessibilityTree();',
  '  const has = tree.includes("automationId=\\"field-1\\"");',
  '  rows.push({ at: Math.round(performance.now() - t0), has });',
  '  if (has) break;',
  '  await new Promise(r => setTimeout(r, 400));',
  '}',
  'inspect(JSON.stringify({ reads: rows.length, found: rows.at(-1).has, ms: rows.at(-1).at }));',
].join('\n')
for (const condition of ['visible', 'covered', 'visible', 'covered', 'visible', 'covered'].slice(0, rounds * 2)) {
  const a = await startFormFixture({ fields: 3 })
  const winA = await openAppWindow(a.url, { position: { x: 0, y: 0 } })
  let b, winB
  await delay(1500)
  if (condition === 'covered') {
    b = await startFormFixture({ fields: 3 })
    winB = await openAppWindow(b.url, { position: { x: 0, y: 0 } })
    await delay(1500)
  }
  try {
    await cua.run(selectWindow({ app: /edge/i, title: a.title }), 'Select window A')
    const out = await cua.run(probe, 'Probe content of A')
    console.log(condition.padEnd(8), out.text.split('\n').find(l => l.startsWith('{')))
  } catch (e) { console.log(condition, 'ERROR', e.message.slice(0, 200)) }
  await winB?.close().catch(() => {}); await b?.close().catch(() => {})
  await winA.close().catch(() => {}); await a.close().catch(() => {})
}
await cua.close().catch(() => {})
process.exit(0)
