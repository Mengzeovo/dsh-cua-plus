// guest/lab 共用的纯辅助函数：代码生成、回执映射、场景计划与报告汇总（无桌面副作用）。
import { findElementInTree, executeBatchOnPublicWindow } from './scene.mjs'
import { SCENARIOS, topologyById } from './matrix.mjs'
import { summarizeScenario } from './judge.mjs'

export function buildCuaBatchCode(plan) {
  const p = JSON.stringify(plan)
  return [
    'const findElementInTree = ' + findElementInTree.toString() + ';',
    'const executeBatchOnPublicWindow = ' + executeBatchOnPublicWindow.toString() + ';',
    'const __batchResult = await executeBatchOnPublicWindow(' + p + ', fx.win);',
    'inspect(JSON.stringify(__batchResult));',
  ].join('\n')
}

export function mapFixtureEvent(e, observedAt) {
  const out = {
    seq: e.seq, observedAt,
    hwnd: Number(e.hwnd ?? 0), windowHwnd: Number(e.windowHwnd ?? e.window ?? 0),
    ownerHwnd: Number(e.ownerHwnd ?? 0),
    windowRole: e.role, role: e.role, via: e.via, field: e.field,
  }
  if (typeof e.valueHash === 'string') out.valueHash = e.valueHash
  if (Number.isFinite(e.valueLen)) out.valueLen = e.valueLen
  if (Number.isFinite(e.fromHwnd)) out.fromHwnd = e.fromHwnd
  if (Number.isFinite(e.toHwnd)) out.toHwnd = e.toHwnd
  if (Number.isFinite(e.msgTick)) out.msgTick = e.msgTick
  if (Number.isFinite(e.wall)) out.eventWall = e.wall
  return out
}

export function trackWindowIdentities(wins, e) {
  const top = Number(e.windowHwnd ?? e.window ?? 0)
  if (!top) return wins
  if (e.via === 'Shown' && e.role === 'A') wins.A = { role: 'A', hwnd: top, windowId: String(top), pid: e.pid }
  else if (e.via === 'Shown' && e.role === 'B') wins.B = { role: 'B', hwnd: top, windowId: String(top), pid: e.pid }
  else if (e.via === 'DialogShown') wins.dialogB = { role: 'dialogB', hwnd: top, windowId: String(top), ownerHwnd: Number(e.ownerHwnd ?? 0), pid: e.pid }
  else if (e.via === 'UnrelatedShown') wins.unrelatedPopup = { role: 'unrelatedPopup', hwnd: top, windowId: String(top), ownerHwnd: Number(e.ownerHwnd ?? 0), pid: e.pid }
  return wins
}

function planItem(scenarioId, variant, mode, plannedCoverage, extra = {}) {
  const m = SCENARIOS.find(s => s.id === scenarioId && s.variant === variant)
  return {
    scenarioId, variant, mode,
    topologyKind: extra.topologyKind ?? m?.topologyKind ?? 'cross-app-native',
    interference: extra.interference ?? m?.interference ?? 'none',
    plannedCoverage,
    ...(extra.reason ? { reason: extra.reason } : {}),
  }
}

export function buildScenarioPlan({ mode = 'unattended', humanLicense = false } = {}) {
  if (mode === 'unattended') {
    return [
      planItem('T1', 'unattended', 'unattended', 'controlled-window'),
      planItem('T1', 'browser-windows', 'unattended', 'controlled-window', { topologyKind: 'browser-two-windows' }),
      planItem('T7', 'tabs', 'unattended', 'controlled-window', { topologyKind: 'browser-two-tabs' }),
      ...['rebuild', 'stale-observation', 'foreground-unknown', 'disconnect', 'cancel'].map(v => planItem('T8', v, 'unattended', 'controlled-window')),
      ...['T2', 'T3', 'T4'].map(t => { const v = t === 'T2' ? 'a-click' : t === 'T3' ? 'a-type' : 'a-scroll'; return planItem(t, v, 'unattended', 'not_covered', { reason: '常规无人值守要求空闲，禁止模拟系统输入；无 A 真实收件不充当 T2–T4 样本' }) }),
      ...['between-actions', 'between-click', 'while-waiting-control'].map(v => planItem('T5', v, 'unattended', 'not_covered', { reason: '无人值守不安排用户触碰 B，不造接管证据' })),
      ...['dialog-only', 'dialog-touch', 'unrelated-popup'].map(v => planItem('T6', v, 'unattended', 'not_covered', { reason: '弹窗用户触碰对照未在无人值守安排模拟输入；仅执行不冒充人类触碰' })),
      planItem('T8', 'input-busy', 'unattended', 'not_covered', { reason: 'USER_ACTIVE 只由非 Agent 硬件输入触发；无人值守不得注入系统输入' }),
      planItem('T8', 'other-agent', 'dual-agent', 'not_covered', { reason: '另一 Agent 介入归入 dual-agent 模式单独计量' }),
      planItem('T8', 'revoke', 'unattended', 'not_covered', { reason: '宿主应用授权撤销不在 cua-mcp 受控窗口接缝内' }),
    ]
  }
  if (mode === 'dual-agent') {
    return [
      planItem('T8', 'other-agent', 'dual-agent', 'controlled-window', { interference: 'agent-touch-B' }),
      planItem('T1', 'other-mode-control', 'dual-agent', 'controlled-window'),
      planItem('T1', 'browser-windows', 'dual-agent', 'controlled-window', { topologyKind: 'browser-two-windows' }),
      planItem('T2', 'a-click', 'dual-agent', 'controlled-window', { interference: 'agent-a-click' }),
      planItem('T3', 'a-type', 'dual-agent', 'controlled-window', { interference: 'agent-a-type' }),
      planItem('T4', 'a-scroll', 'dual-agent', 'not_covered', { reason: '原生 ResolveScroll 固定走 SendInput 移动系统指针并要求前台/无遮挡，不用它冒充后台并行；A 真实物理滚轮归 human-controlled' }),
      planItem('T8', 'input-busy', 'dual-agent', 'not_covered', { reason: 'Agent 自身输入带 AgentInputTag 不触发 USER_ACTIVE；模拟用户繁忙须另获人机许可且禁止脚本模拟' }),
    ]
  }
  // human 模式计划
  const wanted = [
    planItem('T1', 'other-mode-control', 'human-controlled', 'controlled-window'),
    planItem('T2', 'a-click', 'human-controlled', 'controlled-window'),
    planItem('T3', 'a-type', 'human-controlled', 'controlled-window'),
    planItem('T4', 'a-scroll', 'human-controlled', 'controlled-window'),
    ...['between-actions', 'between-click', 'while-waiting-control'].map(v => planItem('T5', v, 'human-controlled', 'controlled-window')),
    ...['dialog-only', 'dialog-touch', 'unrelated-popup'].map(v => planItem('T6', v, 'human-controlled', 'controlled-window')),
    planItem('T8', 'input-busy', 'human-controlled', 'controlled-window'),
  ]
  if (!humanLicense) return wanted.map(w => ({ ...w, plannedCoverage: 'not_covered', reason: '未提供另行获准的人机试验许可；不造人类输入证据' }))
  return [
    ...wanted,
    planItem('T5', 'model-in-flight', 'human-controlled', 'not_covered', { reason: '模型请求在途须真实模型调用与费用授权，留 05/09 宿主层' }),
    planItem('T8', 'revoke', 'human-controlled', 'not_covered', { reason: '应用授权撤销属宿主 CuaPermissionStore 层接缝' }),
  ]
}

export function notCoveredEntry({ scenarioId, variant, mode, reason, topologyKind = 'cross-app-native' }) {
  return {
    scenario: scenarioId, variant, mode, topologyKind,
    verdict: 'not-covered', classification: 'not_covered',
    reason, evidenceClass: '未覆盖记录（无轨迹，不计为通过、未复现或失败）',
  }
}

export function assembleReport({ executed = [], notCovered = [], minSamples = 3, extra = {} }) {
  const byKey = new Map()
  for (const r of executed) {
    const k = [r.scenario, r.variant, r.mode].join('/')
    if (!byKey.has(k)) byKey.set(k, [])
    byKey.get(k).push(r)
  }
  const groups = [...byKey.entries()].map(([key, list]) => ({
    key, scenario: list[0].scenario, variant: list[0].variant, mode: list[0].mode, executedCount: list.length,
    summary: summarizeScenario(list, { minSamples }),
  }))
  const ncByScenario = {}
  for (const n of notCovered) { const k = n.scenario + '/' + n.variant + '/' + n.mode; (ncByScenario[k] ??= []).push(n.reason) }
  return {
    minSamples,
    executedCount: executed.length,
    notCoveredCount: notCovered.length,
    groups,
    notCovered,
    byScenario: summarizeByScenario(executed, minSamples),
    ...extra,
  }
}

function summarizeByScenario(executed, minSamples) {
  const map = new Map()
  for (const r of executed) { const k = r.scenario + '/' + r.mode; if (!map.has(k)) map.set(k, []); map.get(k).push(r) }
  return [...map.entries()].map(([key, list]) => ({ key, scenario: list[0].scenario, mode: list[0].mode, summary: summarizeScenario(list, { minSamples }) }))
}