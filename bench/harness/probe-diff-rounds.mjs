// 回归验证 showDiff 连续多轮与交替模式（普通读 <-> showDiff）的可靠性与空通知耗时：
//   toggle：每轮先普通读一次（结束监听），再 showDiff 读一次（重新开始监听）；
//   continuous：一直用 showDiff，start 按钮的 ID 沿用第一次读到的。
// 每轮超时后再普通读一次，看当前轮 confirm-<round> 按钮其实在不在。用法：node harness/probe-diff-rounds.mjs [轮数]
import { startDynamicFixture } from '../fixtures/web/server.mjs'
import { openFixtureWindow } from './fixture-window.mjs'
import { connectCua } from './dsh-mcp.mjs'
import { stats } from './results.mjs'

setTimeout(() => { console.log('WATCHDOG'); process.exit(2) }, 900_000).unref()
const ROUNDS = Number(process.argv[2] ?? 10)
const cua = await connectCua({ allowApps: [/edge/i] })
const program = (variant, round) => [
  `const VARIANT = ${JSON.stringify(variant)}; const ROUND = ${round};`,
  `const TARGET = 'automationId="confirm-' + ROUND + '"';`,
  'const hasTarget = text => text.split("\\n").some(l => l.includes(TARGET) && / Button /.test(l) && !/^\\s*ChildRemoved /.test(l));',
  'if (VARIANT === "toggle" || ROUND === 1) {',
  '  if (VARIANT === "toggle") await fx.win.getAccessibilityTree();',
  '  const base = await fx.win.getAccessibilityTree({ showDiff: true });',
  "  globalThis.startId = fx.findControl(base, { role: 'Button', automationId: 'start' });",
  '}',
  'await fx.win.invoke(globalThis.startId);',
  'const t0 = performance.now(); let reads = 0, seen = false, empty = 0; const emptyMs = []; const nonEmptySamples = [];',
  'while (performance.now() - t0 < 5000) {',
  '  const tr = performance.now();',
  '  const d = await fx.win.getAccessibilityTree({ showDiff: true }); reads++;',
  '  const dt = Math.round(performance.now() - tr);',
  '  if (d.startsWith("No UIA notifications")) { empty++; emptyMs.push(dt); }',
  '  else if (nonEmptySamples.length < 3) nonEmptySamples.push(d.split("\\n").slice(0, 4).join(" | ").slice(0, 240));',
  '  if (hasTarget(d)) { seen = true; break; }',
  '}',
  'let presentInFullRead = null;',
  'if (!seen) { const full = await fx.win.getAccessibilityTree(); presentInFullRead = hasTarget(full); globalThis.fullInfo = { lines: full.split("\\n").length, hasStart: full.includes("automationId=\\"start\\""), hasDocument: / Document /.test(full), confirms: full.split("\\n").filter(l => l.includes("confirm-")).map(l => l.trim().slice(0, 120)) }; if (VARIANT === "continuous") { await fx.win.getAccessibilityTree({ showDiff: true }); } }',
  'inspect(JSON.stringify({ seen, reads, empty, emptyMs, ms: Math.round(performance.now() - t0), presentInFullRead, nonEmptySamples: seen ? undefined : nonEmptySamples, full: seen ? undefined : globalThis.fullInfo }));',
].join('\n')
let allOk = true
for (const variant of (process.argv[3] ?? 'toggle,continuous').split(',')) {
  const { fixture, browser } = await openFixtureWindow(cua, () => startDynamicFixture({ delayMs: 500 }), { role: 'Button', automationId: 'start' })
  let ok = 0
  const allEmptyMs = []
  for (let round = 1; round <= ROUNDS; round++) {
    try {
      const out = JSON.parse((await cua.run(program(variant, round), `${variant} round ${round}`)).text.split('\n').find(l => l.startsWith('{')))
      allEmptyMs.push(...(out.emptyMs ?? []))
      if (out.seen) ok++
      else {
        allOk = false
        console.log(variant, 'round', round, JSON.stringify({ ...out, emptyMs: out.emptyMs?.length }), 'page shown:', fixture.state[`shown-${round}`] !== undefined)
      }
    } catch (e) { allOk = false; console.log(variant, 'round', round, 'ERROR', e.message.slice(0, 200)) }
  }
  const emptyStats = allEmptyMs.length ? stats(allEmptyMs) : { p50: null, p95: null }
  console.log(`${variant}: seen ${ok}/${ROUNDS} | emptyReads=${allEmptyMs.length} emptyMs p50=${emptyStats.p50} p95=${emptyStats.p95}`)
  await browser.close().catch(() => {}); await fixture.close().catch(() => {})
}
await cua.close().catch(() => {})
process.exit(allOk ? 0 : 1)