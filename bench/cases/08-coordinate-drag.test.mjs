// 用例 8：只能靠坐标的拖拽。
// 靶子是一整块空白面板（控件树里没有可用的子元素），只能先截图、再按窗口内的相对坐标（千分比）拖动。
// 靶子记录鼠标按下、抬起的屏幕坐标和中间的移动次数；按它报告的窗口外框换算期望坐标，允许 10 像素误差。
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { startNativeFixture } from '../harness/native-fixture.mjs'
import { openFixtureWindow } from '../harness/fixture-window.mjs'
import { connectCua } from '../harness/dsh-mcp.mjs'
import { skipIfLocked } from '../harness/desktop.mjs'
import { record } from '../harness/results.mjs'

const TOLERANCE = 10
const drags = [[[250, 300], [750, 700]], [[800, 200], [200, 800]], [[500, 500], [520, 480]]]
const skip = skipIfLocked()
let cua
before(async () => { if (!skip) cua = await connectCua({ allowApps: [/dsh-cua-fixture/i] }) })
after(async () => { await cua?.close() })

describe('空白面板上的拖拽', { skip }, () => {
  let fixture
  before(async () => {
    ;({ fixture } = await openFixtureWindow(cua, () => startNativeFixture({ mode: 'drag', size: { width: 800, height: 600 } }), { automationId: 'canvas1' }, { app: /dsh-cua-fixture\.exe$/i }))
  })
  after(async () => { await fixture?.close() })

  test('每次拖拽的起点和终点都落在期望位置附近', async () => {
    const [left, top, width, height] = fixture.state.bounds.split(',').map(Number)
    const expected = ([rx, ry]) => [left + Math.round(rx / 1000 * width), top + Math.round(ry / 1000 * height)]
    const rows = []
    for (const [from, to] of drags) {
      const downs = fixture.events.filter(e => e.field === 'down').length
      const ups = fixture.events.filter(e => e.field === 'up').length
      const row = { from, to }
      try {
        const run = await cua.run([
          'const s = performance.now(); await fx.win.getScreenshot(); const shotMs = Math.round(performance.now() - s);',
          `const t = performance.now(); await fx.win.drag(${JSON.stringify(from)}, ${JSON.stringify(to)}, { relative: true }); const dragMs = Math.round(performance.now() - t);`,
          'inspect(JSON.stringify({ shotMs, dragMs }));',
        ].join('\n'), 'Drag by relative coordinates')
        Object.assign(row, JSON.parse(run.text.split('\n').find(l => l.startsWith('{'))))
      } catch (e) { row.error = /([A-Z][A-Z_]{3,}):/.exec(e.message)?.[1] ?? e.message.slice(0, 160) }
      const until = Date.now() + 3000
      while (fixture.events.filter(e => e.field === 'up').length === ups && Date.now() < until) await new Promise(r => setTimeout(r, 25))
      const down = fixture.events.filter(e => e.field === 'down').slice(downs)[0]?.value?.split(',').map(Number)
      const up = fixture.events.filter(e => e.field === 'up').slice(ups)[0]?.value?.split(',').map(Number)
      const off = (got, want) => got ? Math.max(Math.abs(got[0] - want[0]), Math.abs(got[1] - want[1])) : null
      Object.assign(row, { down, up, moves: Number(fixture.state.moves ?? 0), downOffPx: off(down, expected(from)), upOffPx: off(up, expected(to)) })
      rows.push(row)
    }
    await record('08-drag', { window: fixture.state.bounds, tolerancePx: TOLERANCE, rows })
    for (const r of rows) {
      assert.ok(r.downOffPx !== null && r.downOffPx <= TOLERANCE, `起点偏差：${JSON.stringify(r)}`)
      assert.ok(r.upOffPx !== null && r.upOffPx <= TOLERANCE, `终点偏差：${JSON.stringify(r)}`)
    }
  })
})
