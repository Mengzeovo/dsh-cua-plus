// 用例 4 的操作清单：每项是一段 cua 程序加一个核对函数。
// 程序先读一次树找控件（按 AutomationId），只对操作本身计时；核对只看靶子上报的状态。
import { setTimeout as delay } from 'node:timers/promises'

async function waitUntil(check, timeoutMs = 3000) {
  const until = Date.now() + timeoutMs
  while (!check() && Date.now() < until) await delay(25)
  return check()
}

const find = keys => [
  'const tree = await fx.win.getAccessibilityTree();',
  ...keys.map(k => `const ${k} = fx.findControl(tree, { automationId: ${JSON.stringify(k)} });`),
].join('\n')

/** 计时一段操作，输出 { ms, ...extra }。 */
const timed = (body, extra = '{}') => [
  'const t = performance.now();',
  body,
  `inspect(JSON.stringify({ ms: Math.round(performance.now() - t), ...(${extra}) }));`,
].join('\n')

const clicks = fixture => Number(fixture.state.button1 ?? 0)

export const matrixOperations = [
  {
    name: 'read',
    program: [
      'const t = performance.now(); const tree = await fx.win.getAccessibilityTree(); const ms = Math.round(performance.now() - t);',
      "const missing = ['text1', 'button1', 'check1', 'combo1'].filter(k => { try { fx.findControl(tree, { automationId: k }); return false; } catch { return true; } });",
      "inspect(JSON.stringify({ ms, lines: tree.split('\\n').length, missing }));",
    ].join('\n'),
    verify: async (fixture, row) => Array.isArray(row.missing) && row.missing.length === 0,
  },
  {
    name: 'invoke 按钮',
    program: [find(['button1']), timed('const r = await fx.win.invoke(button1);', '{ dispatched: r?.dispatched }')].join('\n'),
    verify: (fixture, row, before) => waitUntil(() => clicks(fixture) > Number(before.button1 ?? 0)),
  },
  {
    name: 'setValue 文本框',
    program: [find(['text1']), timed("await fx.win.setValue(text1, '设值A1');")].join('\n'),
    verify: fixture => waitUntil(() => fixture.state.text1 === '设值A1'),
  },
  {
    name: 'click 按钮（模拟点击）',
    program: [find(['button1']), timed('await fx.win.click(button1);')].join('\n'),
    verify: (fixture, row, before) => waitUntil(() => clicks(fixture) > Number(before.button1 ?? 0)),
  },
  {
    name: 'click + typeText',
    program: [find(['text1']), timed("await fx.win.click(text1); await fx.win.typeText('typed测试');")].join('\n'),
    verify: fixture => waitUntil(() => String(fixture.state.text1 ?? '').includes('typed测试')),
  },
  {
    name: 'Toggle 复选框',
    program: [find(['check1']), timed("await fx.win.performAction(check1, 'Toggle.Toggle');")].join('\n'),
    verify: (fixture, row, before) => waitUntil(() => fixture.state.check1 !== undefined && fixture.state.check1 !== (before.check1 ?? 'false')),
  },
  {
    name: '下拉框选“乙”（展开后选列表项）',
    program: [
      find(['combo1']),
      timed([
        "await fx.win.performAction(combo1, 'ExpandCollapse.Expand');",
        'await new Promise(r => setTimeout(r, 300));',
        'const open = await fx.win.getAccessibilityTree({ includeMenus: true });',
        "const item = fx.findControl(open, { role: 'ListItem', name: '乙', pattern: 'SelectionItem' });",
        "await fx.win.performAction(item, 'SelectionItem.Select');",
        "try { await fx.win.performAction(combo1, 'ExpandCollapse.Collapse'); } catch {}",
      ].join('\n')),
    ].join('\n'),
    verify: fixture => waitUntil(() => fixture.state.combo1 === '乙'),
  },
  {
    name: '组合键 Ctrl+A 再 Delete 清空文本框',
    program: [find(['text1']), timed("await fx.win.click(text1); await fx.win.pressKey('a', ['ctrl']); await fx.win.pressKey('Delete');")].join('\n'),
    verify: fixture => waitUntil(() => fixture.state.text1 === ''),
  },
  {
    name: '截图',
    program: timed('const img = await fx.win.getScreenshot();', '{ width: img?.width, height: img?.height }'),
    verify: async (fixture, row) => row.width > 0 && row.height > 0,
  },
]
