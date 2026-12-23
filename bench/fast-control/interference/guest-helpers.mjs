// guest/lab 共用的纯辅助函数：代码生成、回执映射、场景计划与报告汇总（无桌面副作用）。
import { findElementInTree, executeBatchOnPublicWindow } from './scene.mjs'
import { SCENARIOS } from './matrix.mjs'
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

// observedAt 参数为驱动侧管道/回执接收时刻；eventAt 为靶子自身事件创建墙钟（e.wall），二者分开。
export function mapFixtureEvent(e, observedAt) {
  const out = {
    seq: e.seq, observedAt,
    hwnd: Number(e.hwnd ?? 0), windowHwnd: Number(e.windowHwnd ?? e.window ?? 0),
    ownerHwnd: Number(e.ownerHwnd ?? 0),
    windowRole: e.role, role: e.role, via: e.via, field: e.field,
  }
  if (Number.isFinite(e.wall)) { out.eventAt = e.wall; out.eventWall = e.wall }
  if (typeof e.valueHash === 'string') out.valueHash = e.valueHash
  if (Number.isFinite(e.valueLen)) out.valueLen = e.valueLen
  if (Number.isFinite(e.fromHwnd)) out.fromHwnd = e.fromHwnd
  if (Number.isFinite(e.toHwnd)) out.toHwnd = e.toHwnd
  if (Number.isFinite(e.msgTick)) out.msgTick = e.msgTick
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

const SEAM_NOT_COVERED = {
  'T5/model-in-flight': '模型请求在途介入须真实模型调用与费用授权，且属宿主层接缝，留 05/09',
  'T6/dialog-only': '受控窗口批执行器无派发前归属模态门禁；弹窗仅出现后的业务停发留 05/09',
  'T6/dialog-touch': '归属模态被触碰后的下一动作拦截须宿主批内门禁（05），不在无门禁受控批上试发业务输入',
  'T8/revoke': '应用授权撤销属宿主 CuaPermissionStore/ApplicationAccess 层接缝，cua 受控窗口不冒充覆盖',
  'T8/cancel': '取消须传输层取消回执、非空计划步骤对账与终态证据，旧受控批空 actions 路径已废弃',
  'T8/disconnect': '断连须传输层关闭与关闭后调用被拒证据，禁止伪造 setValue 记录',
  'T8/foreground-change': 'T8 前台变化需真人切换或宿主前台钩子核验；受控批无派发前前台门禁，不以盲跑两步冒充',
  'T8/foreground-unknown': '真实桌面不能安全强制 foregroundChanged=null；保留离线判据反例，实机交宿主层',
}

function coverageDecision(s, mode, humanLicense) {
  const key = s.id + '/' + s.variant
  if (mode === 'human' && !humanLicense) return { plannedCoverage: 'not_covered', reason: '未提供另行获准的人机试验许可；human 模式计划项默认不自动放行' }
  if (SEAM_NOT_COVERED[key]) return { plannedCoverage: 'not_covered', reason: SEAM_NOT_COVERED[key] }
  if (s.id === 'T7') return { plannedCoverage: 'controlled-window' }
  if (s.id === 'T1') return { plannedCoverage: 'controlled-window' }
  if (['T2', 'T3', 'T4'].includes(s.id)) {
    if (mode === 'unattended') return { plannedCoverage: 'not_covered', reason: '常规无人值守要求空闲，禁止模拟系统输入；无 A 已证收件不充当 T2–T4 样本' }
    if (mode === 'dual-agent') {
      if (s.id === 'T4') return { plannedCoverage: 'not_covered', reason: '原生 scroll 走 SendInput 移动系统指针，不作为后台隔离样本；物理滚轮归获准 human 模式' }
      return { plannedCoverage: 'controlled-window' }
    }
    return { plannedCoverage: 'controlled-window' }
  }
  if (s.id === 'T5') {
    return { plannedCoverage: 'not_covered', reason: 'T5 是用户触碰 B 场景：无人/双 Agent 不模拟用户触碰，peer 触碰归 T8 other-agent' }
  }
  if (s.id === 'T6' && s.variant === 'unrelated-popup') {
    if (mode === 'human' && humanLicense) return { plannedCoverage: 'controlled-window' }
    return { plannedCoverage: 'not_covered', reason: '用户操作同进程无关窗需获准真人输入；同应用无关独立窗拓扑已由 T1 same-app-sibling 计划项覆盖' }
  }
  if (s.id === 'T8' && s.variant === 'input-busy') {
    return mode === 'human' ? { plannedCoverage: 'controlled-window' } : { plannedCoverage: 'not_covered', reason: 'USER_ACTIVE 只能由非 Agent 真人硬件输入触发，严禁模拟输入' }
  }
  if (s.id === 'T8' && s.variant === 'other-agent') {
    return mode === 'dual-agent' ? { plannedCoverage: 'controlled-window' } : { plannedCoverage: 'not_covered', reason: '另一 Agent 介入归 dual-agent 模式单独计量' }
  }
  if (s.id === 'T8') return { plannedCoverage: 'controlled-window' }
  return { plannedCoverage: 'not_covered', reason: '未声明受控窗口接缝覆盖' }
}

export function buildScenarioPlan({ mode = 'unattended', humanLicense = false } = {}) {
  if (!['unattended', 'dual-agent', 'human'].includes(mode)) throw new Error('未知模式: ' + mode)
  const itemMode = mode === 'human' ? 'human-controlled' : mode
  return SCENARIOS.map(s => {
    const topologyKind = s.topologyKind ?? 'cross-app-native'
    const d = coverageDecision(s, mode, humanLicense)
    return {
      scenarioId: s.id, variant: s.variant, mode: itemMode, topologyKind, interference: s.interference,
      requiresHumanLicense: Boolean(s.requiresHumanLicense),
      ...d,
    }
  })
}

export function notCoveredEntry({ scenarioId, variant, mode, reason, topologyKind = 'cross-app-native' }) {
  return {
    scenario: scenarioId, variant, mode, topologyKind,
    verdict: 'not_covered', classification: 'not_covered',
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
