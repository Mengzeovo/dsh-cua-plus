// showDiff 连续多轮时偶尔收不到任何通知：比较两种用法的可靠性。
//   toggle：每轮先普通读一次（结束监听），再 showDiff 读一次（重新开始监听）；
//   continuous：一直用 showDiff，start 按钮的 ID 沿用第一次读到的。
// 每轮超时后再普通读一次，看按钮其实在不在。用法：node harness/probe-diff-rounds.mjs [轮数]
import { startDynamicFixture } from '../fixtures/web/server.mjs'
import { openFixtureWindow } from './fixture-window.mjs'
import { connectCua } from './dsh-mcp.mjs'

setTimeout(() => { console.log('WATCHDOG'); process.exit(2) }, 900_000).unref()
const ROUNDS = Number(process.argv[2] ?? 10)
const cua = await connectCua({ allowApps: [/edge/i] })
const program = (variant, round) => [
  `const VARIANT = ${JSON.stringify(variant)}; const ROUND = ${round};`,
  'if (VARIANT === "toggle" || ROUND === 1) {',
  '  if (VARIANT === "toggle") await fx.win.getAccessibilityTree();',
  '  const base = await fx.win.getAccessibilityTree({ showDiff: true });',
  "  globalThis.startId = fx.findControl(base, { role: 'Button', automationId: 'start' });",
  '}',
  'await fx.win.invoke(globalThis.startId);',
  'const t0 = performance.now(); let reads = 0, seen = false, empty = 0;',
  'while (performance.now() - t0 < 5000) {',
  '  const d = await fx.win.getAccessibilityTree({ showDiff: true }); reads++;',
  '  if (d.startsWith("No UIA notifications")) empty++;',
  "  if (/ChildAdded \\[[^\\]]+\\] Button \"确认\"/.test(d) || d.includes('automationId=\"confirm\"')) { seen = true; break; }",
  '}',
  'let presentInFullRead = null;',
  'if (!seen) { const full = await fx.win.getAccessibilityTree(); presentInFullRead = full.includes("automationId=\\"confirm\\""); globalThis.fullInfo = { lines: full.split("\\n").length, hasStart: full.includes("automationId=\\"start\\""), hasDocument: / Document /.test(full) }; if (VARIANT === "continuous") { const b = await fx.win.getAccessibilityTree({ showDiff: true }); } }',
  'inspect(JSON.stringify({ seen, reads, empty, ms: Math.round(performance.now() - t0), presentInFullRead, full: seen ? undefined : globalThis.fullInfo }));',
].join('\n')
for (const variant of (process.argv[3] ?? 'toggle,continuous').split(',')) {
  const { fixture, browser } = await openFixtureWindow(cua, () => startDynamicFixture({ delayMs: 500 }), { role: 'Button', automationId: 'start' })
  let ok = 0
  for (let round = 1; round <= ROUNDS; round++) {
    try {
      const out = JSON.parse((await cua.run(program(variant, round), `${variant} round ${round}`)).text.split('\n').find(l => l.startsWith('{')))
      if (out.seen) ok++
      else console.log(variant, 'round', round, JSON.stringify(out), 'page shown:', fixture.state[`shown-${round}`] !== undefined)
    } catch (e) { console.log(variant, 'round', round, 'ERROR', e.message.slice(0, 200)) }
  }
  console.log(`${variant}: seen ${ok}/${ROUNDS}`)
  await browser.close().catch(() => {}); await fixture.close().catch(() => {})
}
await cua.close().catch(() => {})
process.exit(0)