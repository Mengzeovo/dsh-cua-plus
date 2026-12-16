// 在 cua 程序里复用的代码片段。程序跑在 cua-mcp 的持久环境里，跨调用的状态挂在 globalThis.fx 上。

/**
 * 生成一段程序：按标题找到靶子窗口，存进 globalThis.fx = { app, win, info, findControl }。
 * findControl(tree, { role, name, automationId }) 在控件树文本里找唯一匹配的控件，返回它的元素 ID。
 * @param {{ app: RegExp, title: string, timeoutMs?: number }} target
 */
export function selectWindow({ app, title, timeoutMs = 20_000 }) {
  return [
    `const APP = new RegExp(${JSON.stringify(app.source)}, ${JSON.stringify(app.flags)});`,
    `const TITLE = ${JSON.stringify(title)};`,
    `const deadline = Date.now() + ${timeoutMs}; let found;`,
    'while (!found && Date.now() < deadline) {',
    '  for (const a of await cua.listApps()) {',
    // 只按应用 ID 匹配：靶子窗口用应用模式打开，ID 形如 MSEdge.127.0.0.1_/form.edgeXXXX.Default。
    // 不能按名字宽泛匹配，否则会去申请你自己正在用的浏览器（测试客户端会拒绝，但不该去问）。
    '    if (!APP.test(a.id)) continue;',
    '    const app = await cua.getApp(a.id);',
    '    const w = (await app.getWindows()).find(x => x.title.includes(TITLE));',
    '    if (w) { found = { appId: a.id, app, win: await app.getWindow(w.windowId), info: w }; break; }',
    '  }',
    '  if (!found) await new Promise(r => setTimeout(r, 200));',
    '}',
    'if (!found) throw new Error(`找不到靶子窗口：${TITLE}`);',
    // 一行控件的格式：- [元素ID] 角色 若干标记 "名称" = "值" automationId="…" patterns=[…]
    'found.findControl = (tree, want) => {',
    '  const hits = [];',
    '  for (const line of tree.split("\\n")) {',
    '    const m = /^\\s*- \\[([^\\]]+)\\] (\\w+)(.*)$/.exec(line); if (!m) continue;',
    '    const [, id, role, rest] = m;',
    '    if (want.role && role !== want.role) continue;',
    '    if (want.automationId && !rest.includes(`automationId=${JSON.stringify(want.automationId)}`)) continue;',
    '    if (want.name && !rest.split(" = ")[0].includes(` ${JSON.stringify(want.name)}`)) continue;',
    '    hits.push(id);',
    '  }',
    '  if (hits.length !== 1) throw new Error(`控件 ${JSON.stringify(want)} 匹配到 ${hits.length} 个`);',
    '  return hits[0];',
    '};',
    // Chromium 首次被读时页面内容可能还没进控件树：反复读树直到目标出现，并记下读了几次、花了多久。
    'found.waitControl = async (want, { timeoutMs = 5000, intervalMs = 200 } = {}) => {',
    '  const started = performance.now(); let reads = 0, last;',
    '  for (;;) {',
    '    const tree = await found.win.getAccessibilityTree(); reads++;',
    '    try { return { id: found.findControl(tree, want), tree, reads, ms: performance.now() - started }; } catch (e) {',
    '      const lines = tree.split("\\n"); const d = lines.findIndex(l => / Document /.test(l));',
    '      e.message += ` | 读了 ${reads} 次，最后一次 ${lines.length} 行，Document 在第 ${d} 行：${d >= 0 ? lines.slice(d, d + 4).map(l => l.trim().slice(0, 100)).join(" / ") : lines.slice(0, 6).map(l => l.trim().slice(0, 80)).join(" / ")}`;',
    '      last = e;',
    '    }',
    '    if (performance.now() - started > timeoutMs) {',
    '      const wins = (await found.app.getWindows()).map(w => `${w.windowId}:${w.title}:${w.bounds.width}x${w.bounds.height}:${w.isOnScreen}`);',
    '      last.message += ` | 选中窗口 ${found.info.windowId}，应用的全部窗口 ${JSON.stringify(wins)}`;',
    '      throw last;',
    '    }',
    '    await new Promise(r => setTimeout(r, intervalMs));',
    '  }',
    '};',
    'globalThis.fx = found;',
    'inspect(JSON.stringify(found.info));',
  ].join('\n')
}