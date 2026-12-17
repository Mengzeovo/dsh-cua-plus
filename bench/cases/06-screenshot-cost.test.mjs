// 用例 6：截图成本。窗口越大，截图越慢、图片越大，交给模型的输入也越多。
// 同一个 WinForms 窗口（声明 DPI 感知）开三种尺寸，各截 5 次，记录耗时、返回的图片尺寸和 MCP 结果里的图片字节数。
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { startNativeFixture } from '../harness/native-fixture.mjs'
import { openFixtureWindow } from '../harness/fixture-window.mjs'
import { connectCua } from '../harness/dsh-mcp.mjs'
import { skipIfLocked } from '../harness/desktop.mjs'
import { record, stats } from '../harness/results.mjs'

const skip = skipIfLocked()
let cua
before(async () => { if (!skip) cua = await connectCua({ allowApps: [/dsh-cua-fixture/i] }) })
after(async () => { await cua?.close() })

for (const [width, height] of [[480, 360], [1024, 768], [1600, 1000]]) {
  describe(`窗口 ${width}×${height}`, { skip }, () => {
    let fixture
    before(async () => {
      ;({ fixture } = await openFixtureWindow(cua, () => startNativeFixture({ mode: 'forms-dpi', size: { width, height } }), { automationId: 'text1' }, { app: /dsh-cua-fixture\.exe$/i }))
    })
    after(async () => { await fixture?.close() })

    test('截图 5 次：每次都返回图片，记录耗时和图片字节数', async () => {
      const shots = []
      for (let i = 0; i < 5; i++) {
        const run = await cua.run([
          'const t = performance.now(); const img = await fx.win.getScreenshot(); const ms = Math.round(performance.now() - t);',
          'inspect(JSON.stringify({ ms, width: img?.width, height: img?.height }));',
          'inspect(img);',
        ].join('\n'), `Screenshot ${i + 1}`)
        const m = JSON.parse(run.text.split('\n').find(l => l.startsWith('{')))
        const images = run.content.filter(c => c.type === 'image')
        const bytes = images.reduce((sum, c) => sum + Buffer.from(c.data ?? '', 'base64').length, 0)
        shots.push({ ...m, callMs: Math.round(run.ms), images: images.length, mime: images[0]?.mimeType, bytes })
      }
      await record(`06-screenshot-${width}x${height}`, { window: { width, height }, image: { width: shots[0].width, height: shots[0].height, mime: shots[0].mime },
        ms: stats(shots.map(s => s.ms)), callMs: stats(shots.map(s => s.callMs)), bytes: stats(shots.map(s => s.bytes)), shots })
      for (const s of shots) {
        assert.ok(s.width > 0 && s.height > 0, `截图没有尺寸：${JSON.stringify(s)}`)
        assert.equal(s.images, 1, `MCP 结果里应有一张图片：${JSON.stringify(s)}`)
      }
    })
  })
}
