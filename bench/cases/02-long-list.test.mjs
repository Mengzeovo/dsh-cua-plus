// 用例 2：在长列表里找到一项并按下。暴露读树耗时随界面规模增长的情况，以及默认 2000 个元素上限会不会截断。
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { startListFixture } from '../fixtures/web/server.mjs'
import { openFixtureWindow } from '../harness/fixture-window.mjs'
import { connectCua } from '../harness/dsh-mcp.mjs'
import { skipIfLocked } from '../harness/desktop.mjs'
import { record } from '../harness/results.mjs'

const skip = skipIfLocked()
let cua
before(async () => { if (!skip) cua = await connectCua({ allowApps: [/edge/i] }) })
after(async () => { await cua?.close() })

/** 先用默认参数读树；目标不在树里时，把元素上限提到 Windows 允许的最大值 10000 再读。按下目标后输出各段耗时。 */
function findAndPress(target) {
  return [
    `const WANT = { role: 'Button', automationId: ${JSON.stringify(target)} };`,
    'const attempts = [];',
    'let id;',
    'for (const options of [undefined, { maxElements: 10000, maxDepth: 60 }]) {',
    '  const t = performance.now();',
    '  const tree = await fx.win.getAccessibilityTree(options);',
    '  const row = { options: options ?? "default", ms: performance.now() - t, lines: tree.split("\\n").length, found: false };',
    '  attempts.push(row);',
    '  try { id = fx.findControl(tree, WANT); row.found = true; break; } catch {}',
    '}',
    'if (!id) throw new Error("两次读树都没找到目标");',
    'const t = performance.now(); await fx.win.invoke(id); const invokeMs = performance.now() - t;',
    'inspect(JSON.stringify({ attempts, invokeMs }));',
  ].join('\n')
}

for (const items of [100, 1000, 3000]) {
  describe(`${items} 行列表`, { skip }, () => {
    let fixture, browser, firstContent
    before(async () => {
      ;({ fixture, browser, firstContent } = await openFixtureWindow(cua, () => startListFixture({ items }), { role: 'Button', automationId: 'item-1' }))
    })
    after(async () => { await browser?.close(); await fixture?.close() })

    test(`找到倒数第 10 行并按下：网页收到这次点击`, async () => {
      const target = `item-${items - 9}`
      const run = await cua.run(findAndPress(target), `Find and press ${target}`, 300_000)
      const m = JSON.parse(run.text.split('\n').find(l => l.startsWith('{')))
      const pressed = await fixture.waitFor('pressed', target, 5000)
      await record(`02-list-${items}`, { items, target, firstContent, callMs: run.ms, ...m })
      assert.equal(pressed, target)
    })
  })
}