// 用例 3：等待动态出现的按钮。
// 页面在“开始”被按下后延迟 D 毫秒插入“确认”按钮；程序反复读控件树，一看到就按下。
// 反应延迟 = 页面自己记录的“按钮出现”到“收到点击”的时间，两端都用页面的时钟，不依赖 DSH 的计时。
// 两种读法：full 每次读整棵树；diff 用 showDiff 只取上次读树以来的变化通知。
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { startDynamicFixture } from '../fixtures/web/server.mjs'
import { openFixtureWindow } from '../harness/fixture-window.mjs'
import { connectCua } from '../harness/dsh-mcp.mjs'
import { waitAndPress } from '../harness/programs.mjs'
import { skipIfLocked } from '../harness/desktop.mjs'
import { record, stats } from '../harness/results.mjs'

const ROUNDS = 5
const skip = skipIfLocked()
let cua
before(async () => { if (!skip) cua = await connectCua({ allowApps: [/edge/i] }) })
after(async () => { await cua?.close() })

for (const delayMs of [500, 3000]) {
  for (const strategy of ['full', 'diff']) {
    describe(`按钮在 ${delayMs} 毫秒后出现 · ${strategy}`, { skip }, () => {
      let fixture, browser, firstContent
      before(async () => {
        ;({ fixture, browser, firstContent } = await openFixtureWindow(cua, () => startDynamicFixture({ delayMs }), { role: 'Button', automationId: 'start' }))
      })
      after(async () => { await browser?.close(); await fixture?.close() })

      test(`${strategy} 读法：每轮按钮出现后都被按下，记录反应延迟`, async () => {
        const rounds = []
        for (let round = 1; round <= ROUNDS; round++) {
          let run
          try {
            run = await cua.run(waitAndPress({ start: 'start', target: `confirm-${round}`, strategy, timeoutMs: delayMs + 15_000 }), `Round ${round}: wait and press (${strategy})`, delayMs + 60_000)
          } catch (e) {
            throw new Error(`第 ${round} 轮失败：${e.message.slice(0, 600)} | 页面记录：${JSON.stringify(fixture.state)}`)
          }
          const m = JSON.parse(run.text.split('\n').find(l => l.startsWith('{')))
          const shown = Number(await fixture.waitForField(`shown-${round}`, 5000))
          const clicked = Number(await fixture.waitForField(`clicked-${round}`, 5000))
          rounds.push({ round, reactionMs: clicked - shown, ...m })
        }
        await record(`03-dynamic-${delayMs}-${strategy}`, { delayMs, strategy, firstContent, reaction: stats(rounds.map(r => r.reactionMs)), read: stats(rounds.flatMap(r => r.readMs)), rounds })
        for (const r of rounds) assert.ok(r.reactionMs >= 0 && Number.isFinite(r.reactionMs), `第 ${r.round} 轮没有拿到有效的反应延迟`)
      })
    })
  }
}