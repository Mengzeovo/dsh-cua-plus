// 用例 1：网页表单填写。第一刀只填一个字段，打通 测试 → MCP → DSH 电脑操作 → 浏览器 → 靶子 的整条链路。
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { startFormFixture } from '../fixtures/web/server.mjs'
import { openAppWindow } from '../harness/browser.mjs'
import { connectCua } from '../harness/dsh-mcp.mjs'
import { selectWindow } from '../harness/programs.mjs'

let fixture, browser, cua

before(async () => {
  fixture = await startFormFixture({ fields: 1 })
  browser = await openAppWindow(fixture.url)
  cua = await connectCua({ allowApps: [/edge/i] })
  await cua.run(selectWindow({ app: /edge/i, title: fixture.title }), 'Select the fixture window')
})

after(async () => {
  await cua?.close()
  await browser?.close()
  await fixture?.close()
})

test('setValue 填一个字段后，网页收到这个值', async () => {
  await cua.run([
    "const { id } = await fx.waitControl({ role: 'Edit', automationId: 'field-1' });",
    "await fx.win.setValue(id, 'hello');",
  ].join('\n'), 'Fill Field 1 with setValue')
  assert.equal(await fixture.waitFor('field-1', 'hello'), 'hello')
})
