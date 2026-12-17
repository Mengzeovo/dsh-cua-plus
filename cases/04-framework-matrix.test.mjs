// 用例 4：不同界面框架的能力矩阵。
// 同一组控件（文本框 text1、按钮 button1、复选框 check1、下拉框 combo1）分别用 Chromium 网页、WinForms、WPF 实现，
// 逐项尝试读树、invoke、setValue、模拟点击、打字、切换复选框、下拉选择、组合键、截图；
// 每项是否生效只看靶子自己上报的控件状态，记录成功与否、耗时和错误码。
// 这是刻画用例：断言只要求每个框架都能读到这组控件，其余结果写进矩阵，用来对比优化前后。
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { startControlsFixture } from '../fixtures/web/server.mjs'
import { startNativeFixture } from '../harness/native-fixture.mjs'
import { openFixtureWindow } from '../harness/fixture-window.mjs'
import { connectCua } from '../harness/dsh-mcp.mjs'
import { matrixOperations } from '../harness/matrix.mjs'
import { skipIfLocked } from '../harness/desktop.mjs'
import { record } from '../harness/results.mjs'

const skip = skipIfLocked()
let cua
before(async () => { if (!skip) cua = await connectCua({ allowApps: [/edge/i, /dsh-cua-fixture/i] }) })
after(async () => { await cua?.close() })

const targets = [
  { name: 'chromium', start: () => startControlsFixture(), app: /127\.0\.0\.1_/ },
  // winforms 不声明 DPI 感知（老式程序常见），高缩放下由系统拉伸；winforms-dpi 声明系统级 DPI 感知。
  { name: 'winforms', start: () => startNativeFixture({ mode: 'forms' }), app: /dsh-cua-fixture\.exe$/i },
  { name: 'winforms-dpi', start: () => startNativeFixture({ mode: 'forms-dpi' }), app: /dsh-cua-fixture\.exe$/i },
  { name: 'wpf', start: () => startNativeFixture({ mode: 'wpf' }), app: /dsh-cua-fixture\.exe$/i },
]

// DSH_CUA_TARGETS=chromium,wpf 只跑指定的框架。
const only = process.env.DSH_CUA_TARGETS?.split(',')
for (const target of targets.filter(t => !only || only.includes(t.name))) {
  describe(`能力矩阵 · ${target.name}`, { skip }, () => {
    let fixture, browser, firstContent
    before(async () => {
      ;({ fixture, browser, firstContent } = await openFixtureWindow(cua, target.start, { automationId: 'text1' }, { app: target.app }))
    })
    after(async () => { await browser?.close(); await fixture?.close() })

    test('逐项操作并记录是否生效', async () => {
      const rows = []
      for (const op of matrixOperations) {
        const row = { op: op.name }
        const before = { ...fixture.state }
        const seen = fixture.events.length
        try {
          const run = await cua.run(op.program, `Matrix ${target.name}: ${op.name}`, 60_000)
          Object.assign(row, JSON.parse(run.text.split('\n').find(l => l.startsWith('{')) ?? '{}'))
          row.effective = await op.verify(fixture, row, before)
        } catch (e) {
          row.error = /([A-Z][A-Z_]{3,}):/.exec(e.message)?.[1] ?? e.message.slice(0, 160)
          row.effective = false
        }
        // 没生效时记下靶子实际上报了什么，方便判断是操作没到还是核对条件不对。
        if (!row.effective) row.observed = fixture.events.slice(seen).map(e => [e.field, e.value, e.via]).slice(0, 10)
        rows.push(row)
      }
      await record(`04-matrix-${target.name}`, { target: target.name, firstContent, rows })
      const read = rows.find(r => r.op === 'read')
      assert.deepEqual(read?.missing, [], `读树时缺少控件：${JSON.stringify(read)}`)
    })
  })
}