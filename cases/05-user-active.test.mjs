// 用例 5：用户同时在操作电脑。
// 用另一个进程每隔 N 毫秒把系统鼠标来回移动 1 像素，模拟用户正在用电脑；同时对一个 WinForms 窗口做 setValue（后台操作）
// 和“点击 + typeText”（要求桌面安静 0.5 秒）。记录各自的成功率、耗时和错误码。
// 这是真实的系统输入，鼠标会轻微抖动：默认不运行；先告知用户，再设置 DSH_CUA_ALLOW_INPUT=1 运行。
// 整个用例控制在 30 秒左右：三种节奏共用一个窗口，每种做 5 次，鼠标抖动每种最多 8 秒。
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { startNativeFixture, startJiggle } from '../harness/native-fixture.mjs'
import { openFixtureWindow } from '../harness/fixture-window.mjs'
import { connectCua } from '../harness/dsh-mcp.mjs'
import { skipIfLocked } from '../harness/desktop.mjs'
import { record, stats } from '../harness/results.mjs'

const N = 5
const JIGGLE_MAX_MS = 8000
const skip = skipIfLocked() || (process.env.DSH_CUA_ALLOW_INPUT === '1' ? false : '会模拟系统鼠标输入：先告知用户，再设置 DSH_CUA_ALLOW_INPUT=1 运行')

const program = [
  "const tree = await fx.win.getAccessibilityTree(); const id = fx.findControl(tree, { automationId: 'text1' });",
  'const attempt = async (name, f) => { const t = performance.now(); try { await f(); return { name, ok: true, ms: Math.round(performance.now() - t) }; } catch (e) { return { name, ok: false, ms: Math.round(performance.now() - t), code: /([A-Z][A-Z_]{3,}):/.exec(String(e))?.[1] ?? String(e).slice(0, 80) }; } };',
  'const rows = [];',
  `for (let i = 1; i <= ${N}; i++) rows.push(await attempt('setValue', () => fx.win.setValue(id, 'bg' + i)));`,
  `for (let i = 1; i <= ${N}; i++) rows.push(await attempt('click+typeText', async () => { await fx.win.click(id); await fx.win.typeText('k'); }));`,
  'inspect(JSON.stringify(rows));',
].join('\n')

describe('用户同时在用电脑', { skip }, () => {
  let cua, fixture
  before(async () => {
    cua = await connectCua({ allowApps: [/dsh-cua-fixture/i] })
    ;({ fixture } = await openFixtureWindow(cua, () => startNativeFixture({ mode: 'forms-dpi' }), { automationId: 'text1' }, { app: /dsh-cua-fixture\.exe$/i }))
  })
  after(async () => { await fixture?.close(); await cua?.close() })

  for (const intervalMs of [100, 300, 800]) {
    test(`每 ${intervalMs} 毫秒一次鼠标微动：后台 setValue 不受影响，记录打字的成功率和等待时间`, { timeout: 20_000 }, async () => {
      const jiggle = await startJiggle({ durationMs: JIGGLE_MAX_MS, intervalMs })
      let rows, jiggleMs
      try {
        rows = JSON.parse((await cua.run(program, `Operate while user is active (${intervalMs} ms)`, 15_000)).text.split('\n').find(l => l.startsWith('[')))
      } finally { jiggleMs = jiggle.stop() }
      const summary = kind => {
        const r = rows.filter(x => x.name === kind)
        return { ok: r.filter(x => x.ok).length, n: r.length, ms: stats(r.map(x => x.ms)), codes: r.filter(x => !x.ok).reduce((a, x) => ({ ...a, [x.code]: (a[x.code] ?? 0) + 1 }), {}) }
      }
      await record(`05-user-active-${intervalMs}`, { intervalMs, jiggleMs, setValue: summary('setValue'), typing: summary('click+typeText'), rows })
      assert.equal(summary('setValue').ok, N, '后台 setValue 不应该因为用户在操作而失败')
    })
  }
})