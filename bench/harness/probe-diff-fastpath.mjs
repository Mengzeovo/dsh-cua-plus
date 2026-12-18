// 大列表 showDiff 空通知 O(1) 快路径与紧循环 CPU/事件投递验证。
// 覆盖：100/1000/3000 行空 showDiff 耗时与跨快路径 invoke、截断与选项变更回退、连续快路径后 ChildRemoved 保留、3 秒紧循环 CPU/反应延迟。
// 用法：node harness/probe-diff-fastpath.mjs
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { startDynamicFixture, startListFixture } from '../fixtures/web/server.mjs'
import { openFixtureWindow } from './fixture-window.mjs'
import { connectCua } from './dsh-mcp.mjs'
import { stats } from './results.mjs'

setTimeout(() => { console.log('WATCHDOG'); process.exit(2) }, 300_000).unref()

function cpuSeconds(name) {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `$s = (Get-Process -Name '${name}' -ErrorAction SilentlyContinue | Measure-Object -Property CPU -Sum).Sum; if ($null -eq $s) { 0 } else { [math]::Round($s, 4) }`],
    { encoding: 'utf8' })
  return Number((r.stdout ?? '0').trim())
}

const cua = await connectCua({ allowApps: [/edge/i] })

console.log('=== 1. Large-tree O(1) empty-notice showDiff + post-fastpath invoke ===')
for (const items of [100, 1000, 3000]) {
  const targetIdx = items - 10
  const { fixture, browser } = await openFixtureWindow(cua, () => startListFixture({ items }), { role: 'Button', automationId: 'item-1' })
  try {
    const prog = [
      'const opts = { showDiff: true, maxElements: 10000 };',
      'const tPrime = performance.now();',
      'const base = await fx.win.getAccessibilityTree(opts);',
      'const primeMs = Math.round(performance.now() - tPrime);',
      `const targetId = fx.findControl(base, { role: 'Button', automationId: 'item-${targetIdx}' });`,
      'await new Promise(r => setTimeout(r, 200));',
      'await fx.win.getAccessibilityTree(opts);',
      'const times = []; let empties = 0; const nonEmpty = [];',
      'for (let i = 0; i < 20; i++) {',
      '  const t = performance.now();',
      '  const d = await fx.win.getAccessibilityTree(opts);',
      '  times.push(Math.round(performance.now() - t));',
      '  if (d === "No UIA notifications received.") empties++;',
      '  else nonEmpty.push(d.slice(0, 100));',
      '}',
      'const tInv = performance.now();',
      'const inv = await fx.win.invoke(targetId);',
      'const invokeMs = Math.round(performance.now() - tInv);',
      'inspect(JSON.stringify({ baseLines: base.split("\\n").length, primeMs, empties, times, nonEmpty, invokeDispatched: inv.dispatched, invokeMs }));',
    ].join('\n')
    const out = JSON.parse((await cua.run(prog, `list-${items} fastpath`)).text.split('\n').find(l => l.startsWith('{')))
    const pressed = await fixture.waitForField('pressed', 3000)
    const s = stats(out.times)
    console.log(`[FASTPATH] list-${items}: baseLines=${out.baseLines} primeMs=${out.primeMs} empties=${out.empties}/20 p50=${s.p50}ms p95=${s.p95}ms max=${s.max}ms invoke=${out.invokeDispatched}(${out.invokeMs}ms) pressed=${pressed}`)
    assert.ok(out.empties >= 18, `list-${items} expected >=18/20 empty reads, got ${out.empties}`)
    assert.equal(pressed, `item-${targetIdx}`, `list-${items} post-fastpath invoke did not reach target button`)
  } finally {
    await browser.close().catch(() => {})
    await fixture.close().catch(() => {})
  }
}

console.log('=== 2. Truncated baseline & option-change bypass fast path ===')
{
  const { fixture, browser } = await openFixtureWindow(cua, () => startListFixture({ items: 500 }), { role: 'Button', automationId: 'item-1' })
  try {
    const prog = [
      'const t1 = await fx.win.getAccessibilityTree({ showDiff: true, maxElements: 200 });',
      'const t2 = await fx.win.getAccessibilityTree({ showDiff: true, maxElements: 200 });',
      'await fx.win.getAccessibilityTree({ showDiff: true, maxElements: 10000, details: false });',
      'const diffEmpty = await fx.win.getAccessibilityTree({ showDiff: true, maxElements: 10000, details: false });',
      'const detailsChanged = await fx.win.getAccessibilityTree({ showDiff: true, maxElements: 10000, details: true });',
      'inspect(JSON.stringify({',
      '  t1Trunc: t1.includes("[truncated:"),',
      '  t2Trunc: t2.includes("[truncated:"),',
      '  t2IsEmptyMsg: t2 === "No UIA notifications received.",',
      '  diffEmptyMsg: diffEmpty === "No UIA notifications received.",',
      '  detailsLines: detailsChanged.split("\\n").length,',
      '  detailsHasBounds: detailsChanged.includes("bounds="),',
      '}));',
    ].join('\n')
    const out = JSON.parse((await cua.run(prog, 'gate bypass checks')).text.split('\n').find(l => l.startsWith('{')))
    console.log('[GATES]', JSON.stringify(out))
    assert.equal(out.t1Trunc, true, 'First read with maxElements=200 should be truncated')
    assert.equal(out.t2Trunc, true, 'Second read after truncated baseline must return full truncated tree')
    assert.equal(out.t2IsEmptyMsg, false, 'Truncated baseline must never hit empty-notice fast path')
    assert.ok(out.detailsLines > 500 && out.detailsHasBounds, 'Changing details=false->true must bypass fast path and return full tree with bounds')
  } finally {
    await browser.close().catch(() => {})
    await fixture.close().catch(() => {})
  }
}

console.log('=== 3. ChildRemoved preservation across consecutive fast-path reads ===')
{
  const { fixture, browser } = await openFixtureWindow(cua, () => startDynamicFixture({ delayMs: 250 }), { role: 'Button', automationId: 'start' })
  try {
    const prog = [
      'const base = await fx.win.getAccessibilityTree({ showDiff: true });',
      "const startId = fx.findControl(base, { role: 'Button', automationId: 'start' });",
      'await fx.win.invoke(startId);',
      'let confirm1Id = null;',
      'for (let i = 0; i < 400 && !confirm1Id; i++) {',
      '  const d = await fx.win.getAccessibilityTree({ showDiff: true });',
      '  const line = d.split("\\n").find(l => l.includes(\'automationId="confirm-1"\') && / Button /.test(l) && !/^\\s*ChildRemoved /.test(l));',
      '  if (line) confirm1Id = /\\[([^\\]]+)\\]/.exec(line)?.[1];',
      '}',
      'if (!confirm1Id) throw new Error("confirm-1 never appeared");',
      'await new Promise(r => setTimeout(r, 150));',
      'await fx.win.getAccessibilityTree({ showDiff: true });',
      'let consecutiveEmpties = 0;',
      'for (let i = 0; i < 6; i++) {',
      '  if ((await fx.win.getAccessibilityTree({ showDiff: true })) === "No UIA notifications received.") consecutiveEmpties++;',
      '}',
      'await fx.win.invoke(startId);',
      'let sawRemovedWithId = false, confirm2Id = null, removedLines = [];',
      'const t0 = performance.now();',
      'while (performance.now() - t0 < 4000 && !confirm2Id) {',
      '  const d = await fx.win.getAccessibilityTree({ showDiff: true });',
      '  for (const l of d.split("\\n")) {',
      '    if (l.includes("ChildRemoved")) { removedLines.push(l); if (l.includes(`(previous ID ${confirm1Id})`)) sawRemovedWithId = true; }',
      '    if (l.includes(\'automationId="confirm-2"\') && / Button /.test(l) && !/^\\s*ChildRemoved /.test(l)) confirm2Id = /\\[([^\\]]+)\\]/.exec(l)?.[1];',
      '  }',
      '}',
      'if (confirm2Id) await fx.win.invoke(confirm2Id);',
      'inspect(JSON.stringify({ confirm1Id, consecutiveEmpties, sawRemovedWithId, removedLines: removedLines.slice(0, 5), confirm2Id }));',
    ].join('\n')
    const out = JSON.parse((await cua.run(prog, 'ChildRemoved preservation')).text.split('\n').find(l => l.startsWith('{')))
    const clicked2 = await fixture.waitForField('clicked-2', 3000)
    console.log('[CHILD_REMOVED]', JSON.stringify(out), 'clicked2:', clicked2 !== undefined)
    assert.ok(out.consecutiveEmpties >= 5, `expected >=5 consecutive empties, got ${out.consecutiveEmpties}`)
    assert.ok(out.confirm2Id && clicked2 !== undefined, 'confirm-2 must be detected and invoked')
  } finally {
    await browser.close().catch(() => {})
    await fixture.close().catch(() => {})
  }
}

console.log('=== 4. 3-second tight polling loop CPU & event-delivery check ===')
{
  const { fixture, browser } = await openFixtureWindow(cua, () => startDynamicFixture({ delayMs: 3000 }), { role: 'Button', automationId: 'start' })
  try {
    await cua.run([
      'const base = await fx.win.getAccessibilityTree({ showDiff: true });',
      "globalThis.startId = fx.findControl(base, { role: 'Button', automationId: 'start' });",
      'inspect("ready");',
    ].join('\n'), 'tight-loop setup')
    const helperBefore = cpuSeconds('dsh-cua-windows')
    const edgeBefore = cpuSeconds('msedge')
    const wallBefore = Date.now()
    const out = JSON.parse((await cua.run([
      'await fx.win.invoke(globalThis.startId);',
      'const t0 = performance.now(); const readMs = []; let id = null, empties = 0;',
      'while (!id && performance.now() - t0 < 10000) {',
      '  const tr = performance.now();',
      '  const d = await fx.win.getAccessibilityTree({ showDiff: true });',
      '  readMs.push(Math.round(performance.now() - tr));',
      '  if (d === "No UIA notifications received.") empties++;',
      '  const line = d.split("\\n").find(l => l.includes(\'automationId="confirm-1"\') && / Button /.test(l) && !/^\\s*ChildRemoved /.test(l));',
      '  if (line) id = /\\[([^\\]]+)\\]/.exec(line)?.[1];',
      '}',
      'if (!id) throw new Error("confirm-1 timeout in tight loop");',
      'await fx.win.invoke(id);',
      'inspect(JSON.stringify({ reads: readMs.length, empties, readMs, loopMs: Math.round(performance.now() - t0) }));',
    ].join('\n'), '3s tight loop')).text.split('\n').find(l => l.startsWith('{')))
    const wallMs = Date.now() - wallBefore
    const helperCpuMs = Math.round((cpuSeconds('dsh-cua-windows') - helperBefore) * 1000)
    const edgeCpuMs = Math.round((cpuSeconds('msedge') - edgeBefore) * 1000)
    const shown = Number(await fixture.waitForField('shown-1', 3000))
    const clicked = Number(await fixture.waitForField('clicked-1', 3000))
    const reactionMs = Math.round(clicked - shown)
    const s = stats(out.readMs)
    console.log(`[TIGHT_LOOP] reads=${out.reads} empties=${out.empties} p50=${s.p50}ms p95=${s.p95}ms reactionMs=${reactionMs}ms wallMs=${wallMs}ms helperCpuMs=${helperCpuMs}ms (${(helperCpuMs / wallMs * 100).toFixed(1)}% of 1 core) edgeCpuMs=${edgeCpuMs}ms (${(edgeCpuMs / wallMs * 100).toFixed(1)}% of 1 core)`)
    assert.ok(reactionMs >= 0 && reactionMs < 200, `Expected fast reaction (<200ms), got ${reactionMs}ms`)
  } finally {
    await browser.close().catch(() => {})
    await fixture.close().catch(() => {})
  }
}

await cua.close().catch(() => {})
console.log('ALL P0-2 FASTPATH CHECKS PASSED')
process.exit(0)
