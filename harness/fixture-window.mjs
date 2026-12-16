// 打开一个靶子页面并让 cua 选中它的窗口，等页面内容进入控件树。
// 已知问题：Edge 偶尔整页内容一直不进 UIA 树（约四五次里一次，重新获取窗口对象也没用）。
// 这里等 10 秒还没内容就关掉重开一次，并把这件事记进结果，不让它淹没后面的耗时数字。
import { openAppWindow } from './browser.mjs'
import { selectWindow } from './programs.mjs'
import { externalFind } from './uia-external.mjs'

/**
 * @param {object} cua connectCua 返回的连接
 * @param {() => Promise<object>} start 启动靶子的函数，返回 servePage 的结果
 * @param {{ role?: string, automationId: string }} probe 用来判断窗口内容已进树的控件
 * @param {{ app?: RegExp }} options app：按应用 ID 选窗口，默认是 Edge 应用窗口
 * 原生靶子（没有 url）本身就是窗口，不打开浏览器，也不重开。
 */
export async function openFixtureWindow(cua, start, probe, { app = /127\.0\.0\.1_/ } = {}) {
  const fixture = await start()
  const attempts = []
  for (let attempt = 1; attempt <= 2; attempt++) {
    const browser = fixture.url ? await openAppWindow(fixture.url) : null
    try {
      await cua.run(selectWindow({ app, title: fixture.title }), 'Select the fixture window')
      const out = await cua.run([
        `const r = await fx.waitControl(${JSON.stringify(probe)}, { timeoutMs: ${attempt === 1 ? 10_000 : 20_000} });`,
        'inspect(JSON.stringify({ reads: r.reads, ms: Math.round(r.ms) }));',
      ].join('\n'), 'Wait for page content')
      attempts.push(JSON.parse(out.text.split('\n').find(l => l.startsWith('{'))))
      return { fixture, browser, firstContent: { ...attempts.at(-1), relaunched: attempt > 1, failedAttempts: attempts.slice(0, -1) } }
    } catch (e) {
      // 用另一个 UIA 客户端看同一个窗口，积累“是 Chromium 没给内容，还是 DSH 这一侧没读到”的证据。
      let external
      try {
        const hwnd = JSON.parse((await cua.run('inspect(JSON.stringify(fx.info.windowId))', 'Window id')).text.split('\n')[0])
        if (probe.automationId) external = externalFind(hwnd, probe.automationId)
      } catch {}
      attempts.push({ error: String(e.message).slice(0, 300), external })
      await browser?.close().catch(() => {})
      if (attempt === 2 || !browser) { await fixture.close().catch(() => {}); throw e }
    }
  }
}