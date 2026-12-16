// 打开一个靶子页面并让 cua 选中它的窗口，等页面内容进入控件树。
// 已知问题：Edge 偶尔整页内容一直不进 UIA 树（约四五次里一次，重新获取窗口对象也没用）。
// 这里等 10 秒还没内容就关掉重开一次，并把这件事记进结果，不让它淹没后面的耗时数字。
import { openAppWindow } from './browser.mjs'
import { selectWindow } from './programs.mjs'

/**
 * @param {object} cua connectCua 返回的连接
 * @param {() => Promise<object>} start 启动靶子的函数，返回 servePage 的结果
 * @param {{ role: string, automationId: string }} probe 用来判断页面内容已进树的控件
 */
export async function openFixtureWindow(cua, start, probe) {
  const fixture = await start()
  const attempts = []
  for (let attempt = 1; attempt <= 2; attempt++) {
    const browser = await openAppWindow(fixture.url)
    try {
      await cua.run(selectWindow({ app: /127\.0\.0\.1_/, title: fixture.title }), 'Select the fixture window')
      const out = await cua.run([
        `const r = await fx.waitControl(${JSON.stringify(probe)}, { timeoutMs: ${attempt === 1 ? 10_000 : 20_000} });`,
        'inspect(JSON.stringify({ reads: r.reads, ms: Math.round(r.ms) }));',
      ].join('\n'), 'Wait for page content')
      attempts.push(JSON.parse(out.text.split('\n').find(l => l.startsWith('{'))))
      return { fixture, browser, firstContent: { ...attempts.at(-1), relaunched: attempt > 1, failedAttempts: attempt - 1 } }
    } catch (e) {
      attempts.push({ error: String(e.message).slice(0, 300) })
      await browser.close().catch(() => {})
      if (attempt === 2) { await fixture.close().catch(() => {}); throw e }
    }
  }
}
