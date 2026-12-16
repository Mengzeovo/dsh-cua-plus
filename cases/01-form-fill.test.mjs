// 用例 1：网页表单填写。
// 第一刀只填一个字段，打通 测试 → MCP → DSH 电脑操作 → 浏览器 → 靶子 的整条链路；
// 之后填 50 个字段，对比 setValue 与 click + typeText，并记录每个操作的耗时。
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { startFormFixture } from '../fixtures/web/server.mjs'
import { openFixtureWindow } from '../harness/fixture-window.mjs'
import { connectCua } from '../harness/dsh-mcp.mjs'
import { skipIfLocked } from '../harness/desktop.mjs'
import { record, stats } from '../harness/results.mjs'

const skip = skipIfLocked()
let cua
before(async () => { if (!skip) cua = await connectCua({ allowApps: [/edge/i] }) })
after(async () => { await cua?.close() })

/** 为一组测试准备一个新的表单页面，并让 cua 选中它的窗口。 */
function useForm(fields) {
  const ctx = {}
  before(async () => {
    Object.assign(ctx, await openFixtureWindow(cua, () => startFormFixture({ fields }), { role: 'Edit', automationId: 'field-1' }))
  })
  after(async () => {
    await ctx.browser?.close()
    await ctx.fixture?.close()
  })
  return ctx
}

const values = n => Array.from({ length: n }, (_, i) => `值 ${i + 1} · v${i + 1}`)

/**
 * 生成填表程序：读一次树找到全部输入框，再逐个填值；每一步单独计时。
 * typeText 路线要先把控件滚进可见区域：直接点屏幕外的控件会报 INVALID_ARGUMENT（坐标必须在窗口内）。
 */
function fillProgram(n, method) {
  const steps = method === 'setValue'
    ? { setValue: 'await fx.win.setValue(ids[i], VALUES[i]);' }
    : {
        scrollIntoView: "await fx.win.performAction(ids[i], 'ScrollItem.ScrollIntoView');",
        click: 'await fx.win.click(ids[i]);',
        // 用户正在操作电脑时 typeText 会报 USER_ACTIVE（要求桌面安静 0.5 秒）：等 250 毫秒重试，并记下重试次数。
        typeText: 'for (const t1 = performance.now();;) { try { await fx.win.typeText(VALUES[i]); break; } catch (e) { if (!/USER_ACTIVE/.test(String(e)) || performance.now() - t1 > 30000) throw e; userActiveRetries++; await new Promise(r => setTimeout(r, 250)); } }',
      }
  return [
    `const VALUES = ${JSON.stringify(values(n))};`,
    'const t0 = performance.now();',
    "const first = await fx.waitControl({ role: 'Edit', automationId: 'field-1' });",
    `const ids = Array.from({ length: ${n} }, (_, i) => fx.findControl(first.tree, { role: 'Edit', automationId: 'field-' + (i + 1) }));`,
    'const locateMs = performance.now() - t0;',
    `const parts = ${JSON.stringify(Object.fromEntries(Object.keys(steps).map(k => [k, []])))};`,
    'const ops = []; let userActiveRetries = 0;',
    'for (let i = 0; i < ids.length; i++) {',
    '  const start = performance.now(); let t;',
    ...Object.entries(steps).map(([k, code]) => `  t = performance.now(); ${code} parts.${k}.push(performance.now() - t);`),
    '  ops.push(performance.now() - start);',
    '}',
    'inspect(JSON.stringify({ totalMs: performance.now() - t0, locateMs, treeReads: first.reads, ops, parts, userActiveRetries }));',
  ].join('\n')
}

describe('1 个字段', { skip }, () => {
  const ctx = useForm(1)
  test('setValue 填一个字段后，网页收到这个值', async () => {
    await cua.run("const { id } = await fx.waitControl({ role: 'Edit', automationId: 'field-1' }); await fx.win.setValue(id, 'hello');", 'Fill one field')
    assert.equal(await ctx.fixture.waitFor('field-1', 'hello'), 'hello')
  })
})

for (const method of ['setValue', 'typeText']) {
  describe(`50 个字段 · ${method}`, { skip }, () => {
    const ctx = useForm(50)
    test(`${method} 填 50 个字段：全部到达，并记录每个操作的耗时`, async () => {
      const expected = values(50)
      const run = await cua.run(fillProgram(50, method), `Fill 50 fields with ${method}`, 300_000)
      const m = JSON.parse(run.text.split('\n').find(l => l.startsWith('{')))
      const settleStart = Date.now()
      for (let i = 0; i < 50; i++) await ctx.fixture.waitFor(`field-${i + 1}`, expected[i], 10_000)
      const settleMs = Date.now() - settleStart
      const got = Array.from({ length: 50 }, (_, i) => ctx.fixture.state[`field-${i + 1}`])
      const via = ctx.fixture.events.reduce((acc, e) => ({ ...acc, [e.via]: (acc[e.via] ?? 0) + 1 }), {})
      await record(`01-form-50-${method}`, { method, fields: 50, firstContent: ctx.firstContent, callMs: run.ms, ...m, op: stats(m.ops), part: Object.fromEntries(Object.entries(m.parts).map(([k, v]) => [k, stats(v)])), settleMs, via, correct: got.filter((v, i) => v === expected[i]).length })
      assert.deepEqual(got, expected)
    })
  })
}