// 在 cua 程序里复用的代码片段。程序跑在 cua-mcp 的持久环境里，跨调用的状态挂在 globalThis.fx 上。

/**
 * 生成一段程序：按标题找到靶子窗口，存进 globalThis.fx = { app, win, info, findControl }。
 * findControl(tree, { role, name, automationId, pattern }) 在控件树文本里找唯一匹配的控件，返回它的元素 ID。
 * pattern：要求这一行的 patterns 里有它，例如 WPF 下拉框展开后同名列表项出现两份，只有一份带 SelectionItem。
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
    // showDiff 的变化通知把“- ”换成事件名，例如：ChildAdded [元素ID] Button "确认" automationId="confirm" …
    'found.findControl = (tree, want) => {',
    '  const hits = [];',
    '  for (const line of tree.split("\\n")) {',
    '    const m = /^\\s*(?:- |[A-Za-z]+ )\\[([^\\]]+)\\] (\\w+)(.*)$/.exec(line); if (!m) continue;',
    '    const [, id, role, rest] = m;',
    '    if (want.role && role !== want.role) continue;',
    '    if (want.automationId && !rest.includes(`automationId=${JSON.stringify(want.automationId)}`)) continue;',
    '    if (want.name && !rest.split(" = ")[0].includes(` ${JSON.stringify(want.name)}`)) continue;',
    '    if (want.pattern && !rest.includes(`"${want.pattern}"`)) continue;',
    '    hits.push(id);',
    '  }',
    '  const unique = [...new Set(hits)];',
    '  if (unique.length !== 1) throw new Error(`控件 ${JSON.stringify(want)} 匹配到 ${unique.length} 个`);',
    '  return unique[0];',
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
/**
 * 生成一段程序：按下 start 按钮，然后反复读树，直到新的 target 按钮出现就按下它。
 * strategy = 'full'：每次读整棵树。
 * strategy = 'diff'：一直用 showDiff 只取变化通知；第一次在这个窗口上用时先普通读一次、再 showDiff 读一次（返回整棵树）拿到 start 的 ID，之后沿用。
 *   不要每轮在普通读和 showDiff 之间来回切换：实测切换时约 1/8 的轮次通知一直为空，连普通读都看不到新按钮（树停在旧状态）。
 * 上一轮留下的 target 会在按下 start 后被移除；跳过它的 ID 和 ChildRemoved 通知，避免把它当成新按钮。
 * 输出 { reads, readMs[], invokeMs, loopMs }。
 */
export function waitAndPress({ start, target, strategy = 'full', timeoutMs = 15_000 }) {
  return [
    `const OPTS = ${strategy === 'diff' ? '{ showDiff: true }' : 'undefined'};`,
    `const START = { role: 'Button', automationId: ${JSON.stringify(start)} };`,
    `const TARGET_RE = new RegExp(${JSON.stringify(`automationId="${target}"`)});`,
    'const newTargets = (text, skip) => text.split("\\n").filter(l => TARGET_RE.test(l) && / Button /.test(l) && !/^\\s*ChildRemoved /.test(l))',
    '  .map(l => /\\[([^\\]]+)\\]/.exec(l)?.[1]).filter(id => id && id !== skip);',
    'let startId, oldId;',
    'if (OPTS) {',
    '  if (!fx.diffStartId) {',
    '    await fx.win.getAccessibilityTree();',
    '    const base = await fx.win.getAccessibilityTree(OPTS);',
    '    fx.diffStartId = fx.findControl(base, START);',
    '    fx.lastTargetId = newTargets(base)[0];',
    '  }',
    '  startId = fx.diffStartId; oldId = fx.lastTargetId;',
    '} else {',
    '  const base = await fx.win.getAccessibilityTree();',
    '  startId = fx.findControl(base, START); oldId = newTargets(base)[0];',
    '}',
    'await fx.win.invoke(startId);',
    'const t0 = performance.now(); const readMs = []; let id, tree = "";',
    'while (!id) {',
    `  if (performance.now() - t0 > ${timeoutMs}) {`,
    '    const lines = tree.split("\\n");',
    "    throw new Error('等待按钮出现超时 | 读了 ' + readMs.length + ' 次，最后一次 ' + lines.length + ' 行：' + lines.slice(0, 4).map(l => l.trim().slice(0, 120)).join(' / '));",
    '  }',
    '  const t = performance.now(); tree = await fx.win.getAccessibilityTree(OPTS); readMs.push(Math.round(performance.now() - t));',
    '  id = newTargets(tree, oldId)[0];',
    '}',
    'fx.lastTargetId = id;',
    'const ti = performance.now(); await fx.win.invoke(id); const invokeMs = Math.round(performance.now() - ti);',
    'inspect(JSON.stringify({ reads: readMs.length, readMs, invokeMs, loopMs: Math.round(performance.now() - t0) }));',
  ].join('\n')
}
