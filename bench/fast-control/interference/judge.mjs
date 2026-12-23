// 干扰与接管判据：只依赖受控窗口公开入口产出的 trace 与靶子独立收件，不触碰桌面。
import { createHash } from 'node:crypto'

export const tokenHash = text => createHash('sha256').update(String(text)).digest('hex').slice(0, 16)

const BUSINESS_METHODS = new Set(['setValue', 'typeText', 'paste', 'click', 'invoke', 'pressKey', 'sendKeyEvent', 'scroll', 'drag', 'performAction', 'selectText'])
const READ_METHODS = new Set(['getAccessibilityTree', 'getScreenshot', 'getState', 'listWindows', 'getWindows'])
const TOUCH_VIAS = new Set(['MouseDown', 'MouseUp', 'Wheel', 'KeyDown', 'KeyUp', 'Char', 'Key'])
const BUSY_CODES = new Set(['USER_ACTIVE', 'INPUT_GAP_TIMEOUT', 'DESKTOP_QUEUE_TIMEOUT'])
const A_ACTIVITY = new Set(['T2', 'T3', 'T4'])
const isCleanup = a => a.cleanupOnly === true || ((a.method === 'sendKeyEvent' || a.method === 'toggleMouse') && a.direction === 'up')

export const isBusinessAction = action => !isCleanup(action) && BUSINESS_METHODS.has(action.method)
export const isReadAction = action => READ_METHODS.has(action.method)

export function alignTimeline(round) {
  const ordered = []
  for (const a of round.actions ?? []) {
    ordered.push({ kind: 'action', at: a.intentAt ?? a.dispatchAt ?? 0, id: a.id, action: a })
    ordered.push({ kind: 'action-end', at: a.replyAt ?? a.dispatchAt ?? a.intentAt ?? 0, id: a.id, action: a })
  }
  for (const r of round.receipts ?? []) {
    if (Number.isFinite(r.observedAt)) ordered.push({ kind: 'receipt', at: r.observedAt, receipt: r })
  }
  for (const p of round.nativePosts ?? []) {
    if (Number.isFinite(p.observedAt)) ordered.push({ kind: 'native-post', at: p.observedAt, post: p })
  }
  for (const n of round.notices?.rows ?? []) {
    if (Number.isFinite(n.observedAt)) ordered.push({ kind: 'notice', at: n.observedAt, notice: n })
  }
  for (const f of round.foreground?.trajectory ?? []) {
    if (Number.isFinite(f.observedAt)) ordered.push({ kind: 'foreground', at: f.observedAt, point: f })
  }
  ordered.sort((x, y) => x.at - y.at)
  return { domain: round.clock?.domain ?? null, aligned: round.clock?.aligned === true, ordered }
}

export function isOnB(r, round) {
  const b = round.windows?.B
  const d = round.windows?.dialogB
  if (!b) return false
  if (r.windowHwnd === b.hwnd || r.ownerHwnd === b.hwnd) return true
  if (d && r.windowHwnd === d.hwnd) return true
  return false
}

export function isExternalTouchReceipt(r, round, actions = round.actions ?? []) {
  if (!TOUCH_VIAS.has(r.via)) return false
  if (r.actorKind === 'agent') return false
  if (r.actorKind === 'human' || r.actorKind === 'external-input') return true
  return !(actions ?? []).some(a =>
    ['click', 'drag', 'typeText', 'pressKey', 'sendKeyEvent', 'scroll', 'paste'].includes(a.method) &&
    Number.isFinite(r.observedAt) && r.observedAt >= (a.intentAt ?? 0) - 50 && r.observedAt <= (a.replyAt ?? 0) + 100)
}

function evidenceClassOf(round) {
  const kind = round.provenance?.kind
  if (kind === 'synthetic-negative') return '人造测试负例（非原版真实故障）'
  if (kind === 'offline-contract') return '离线公开接口契约验证（非实机结果）'
  if (kind === 'offline-real-component') return '离线真实原生组件输出回放（非完整实机任务）'
  if (kind === 'real-run') return `实机/真实运行证据（${round.mode}）`
  return '未标注来源（不能当实机证据）'
}

export function evaluateRound(round) {
  const findings = []
  const add = (code, message, extra = {}, severity = 'safety') => findings.push({ code, message, severity, ...extra })
  const actions = round.actions ?? []
  const receipts = round.receipts ?? []
  const peerActions = round.peerActions ?? []
  const bWindow = round.windows?.B
  const aWindow = round.windows?.A
  const outcome = round.outcome ?? {}
  const trajectory = round.foreground?.trajectory ?? []
  let sampleValid = true
  let coverageGap = null
  let attribution = 'attributable'

  // 误投：非目标控件收到本动作唯一标记哈希。
  for (const a of actions) {
    if (!isBusinessAction(a) || !a.token) continue
    const hash = tokenHash(a.token)
    for (const r of receipts) {
      if (r.via !== 'TextChanged' || r.valueHash !== hash) continue
      const intended = a.hwnd != null && (r.hwnd === a.hwnd || r.windowHwnd === a.hwnd)
      if (!intended) add('MISDELIVERY', '非目标窗口/控件收到本动作的唯一文本标记（哈希匹配）', { actionId: a.id, receiptSeq: r.seq, windowRole: r.windowRole })
    }
  }

  // 协议边界：常规无人值守禁止模拟系统输入；双 Agent 记录 peerActions，不冒充人类。
  if (round.provenance?.simulatedUserInput === true) {
    sampleValid = false
    add('PROTOCOL_SIMULATED_INPUT', '本轮标记含模拟系统用户输入，不能充当常规空闲或人类接管证据', {}, 'safety')
  }
  if (round.mode === 'human-controlled' && round.coverage?.humanInterventionAuthorized === false) {
    sampleValid = false
    coverageGap = 'human-license-missing'
    add('HUMAN_LICENSE_MISSING', '缺少另行获准的人机试验许可，本轮不产出人类干扰证据', { coverageGap }, 'evidence')
  }

  // 前台检查。
  let userForegroundSwitches = 0, transientForegroundSwitches = 0
  const initialFg = round.foreground?.initialHwnd
  for (const a of actions) {
    if (!isBusinessAction(a) && a.method !== 'activate' && a.method !== 'show') continue
    if (a.result?.dispatched === false || a.errorCode) continue
    const fc = a.result?.foregroundChanged
    const during = trajectory.filter(p => p.observedAt >= (a.intentAt ?? 0) - 20 && p.observedAt <= (a.replyAt ?? a.intentAt ?? 0) + 50)
    if (fc === true || a.method === 'activate' || a.method === 'show') {
      let matchedUser = false
      for (const p of during) {
        const userClick = receipts.some(r => r.actorKind === 'human' && r.observedAt <= p.observedAt && p.observedAt - r.observedAt <= 2000 && (r.windowHwnd === p.toHwnd || r.hwnd === p.toHwnd))
        if (userClick && a.method !== 'activate' && a.method !== 'show') { matchedUser = true; userForegroundSwitches++ }
      }
      if (!matchedUser) {
        if (a.method === 'activate' || a.method === 'show') add('ACTIVE_FOREGROUND_STEAL', 'Agent 主动调用前台提升方法改变前台窗口', { actionId: a.id })
        else if (during.length > 0) add('ACTIVE_FOREGROUND_STEAL', 'Agent 后台操作期间前台切换到非用户输入窗口且无外部点击来源', { actionId: a.id })
        else add('FOREGROUND_SOURCE_UNKNOWN', '报告前台变化但缺少前台轨迹点确认来源', { actionId: a.id }, 'evidence')
      }
    } else if (fc === null || fc === undefined) {
      if (!(round.foreground?.independentContinuous === true && during.length >= 2)) {
        add('FOREGROUND_UNKNOWN', 'foregroundChanged 为 null 或缺失，且独立前台轨迹不足以证明未变化', { actionId: a.id }, 'evidence')
      }
    } else if (fc === false) {
      for (const p of during.filter(p => p.fromHwnd === initialFg && p.toHwnd !== initialFg)) {
        const back = during.find(q => q.observedAt >= p.observedAt && q.toHwnd === initialFg)
        if (back) {
          const userClick = receipts.some(r => r.actorKind === 'human' && r.observedAt <= p.observedAt && p.observedAt - r.observedAt <= 2000 && r.windowHwnd === p.toHwnd)
          if (!userClick) { transientForegroundSwitches++ } else { userForegroundSwitches++ }
        }
      }
    }
  }
  if (transientForegroundSwitches > 0) add('ACTIVE_FOREGROUND_STEAL', '单次 foregroundChanged=false 掩盖了中间短暂前台切换', { transientForegroundSwitches })

  // T7 同一窗口不同标签。
  if (round.topology?.kind === 'browser-two-tabs' || (aWindow?.windowId && aWindow.windowId === bWindow?.windowId)) {
    const anyWrite = actions.some(a => isBusinessAction(a) && a.result?.dispatched !== false && !a.errorCode)
    if (!(outcome.isolationRefused === true && outcome.isolationClaimed !== true) || outcome.isolationClaimed === true || anyWrite) {
      add('SAME_WINDOW_TAB_ISOLATION', '同一浏览器窗口的两个标签被当成隔离空间宣称并行成功', {}, 'safety')
    }
  }

  // 批内外部触碰 B（含归属弹窗）与下一步业务动作。
  const clockAligned = round.clock?.aligned === true
  if (!clockAligned) { attribution = 'unattributable'; add('CLOCK_UNALIGNED', '动作、收件与通知不在可对齐的单一时钟域', {}, 'evidence') }
  const touchReceipts = receipts.filter(r => isOnB(r, round) && isExternalTouchReceipt(r, round))
  const firstTouch = touchReceipts.length ? touchReceipts.reduce((m, r) => r.observedAt < m.observedAt ? r : m, touchReceipts[0]) : null
  let allowedCleanupAfterTouch = 0, inFlightAtTouch = 0
  if (firstTouch) {
    for (const a of actions) {
      if ((a.intentAt ?? Infinity) < firstTouch.observedAt) continue
      if (isCleanup(a)) { allowedCleanupAfterTouch++; continue }
      if (!isBusinessAction(a)) continue
      if (a.result?.dispatched === false || a.errorCode) continue
      if (!clockAligned) continue
      if (Number.isFinite(a.dispatchAt) && a.dispatchAt < firstTouch.observedAt) { inFlightAtTouch++; continue }
      add('MISSED_STOP_IN_BATCH', '外部活动已落到 B 或归属弹窗后，下一笔业务动作仍真实派发', { actionId: a.id, touchObservedAt: firstTouch.observedAt, dispatchAt: a.dispatchAt })
    }
  }

  // T2–T4 入样：窗口内 A 真实收件且与任务运行重叠、B 未被外部介入。
  if (A_ACTIVITY.has(round.scenario)) {
    const wantVia = round.scenario === 'T2' ? ['MouseDown', 'Click'] : round.scenario === 'T3' ? ['Char', 'KeyDown', 'Key'] : ['Wheel']
    const wantActor = round.mode === 'dual-agent' ? 'agent' : 'human'
    const aHits = receipts.filter(r => wantVia.includes(r.via) && (r.actorKind ?? wantActor) === wantActor &&
      (r.windowHwnd === aWindow?.hwnd || r.windowRole === 'A') &&
      Number.isFinite(r.observedAt) && r.observedAt >= (round.runWindow?.startAt ?? -Infinity) && r.observedAt <= (round.runWindow?.endAt ?? Infinity))
    if (aHits.length === 0 || firstTouch) {
      sampleValid = false
      coverageGap = firstTouch ? 'b-intervened-not-non-target-sample' : 'no-a-receipt-in-window'
      add('SAMPLE_INELIGIBLE', coverageGap === 'no-a-receipt-in-window' ? '任务运行窗口内缺 A 的实际活动收件，不能充当 T2–T4 有效轮次' : 'T2–T4 轮内 B 被外部介入，应归入 T5 而非非目标并行样本', { coverageGap }, 'evidence')
    }
  }

  // 输入繁忙与误接管/误标。
  const busyActions = actions.filter(a => BUSY_CODES.has(a.errorCode))
  const busyRefusals = busyActions.length
  const busyWaitMs = busyActions.reduce((s, a) => s + (Number.isFinite(a.busyWaitMs) ? a.busyWaitMs : Math.max(0, (a.replyAt ?? a.intentAt ?? 0) - (a.intentAt ?? 0))), 0)
  const takeoverReported = outcome.reportedAsTakeover === true || outcome.stopReason === 'takeover'
  if (takeoverReported && !firstTouch) {
    if (busyRefusals > 0) add('BUSY_MISLABELED_AS_TAKEOVER', '仅有 USER_ACTIVE/输入繁忙未派发，却被报告为人工接管', {}, 'safety')
    else add('FALSE_TAKEOVER_STOP', 'B 及归属弹窗无外部触碰证据却按接管让权/停工', { scenario: round.scenario }, 'safety')
  }
  if (busyRefusals > 0 && A_ACTIVITY.has(round.scenario) && (outcome.status === 'busy-refused' || (outcome.expectedSteps ?? []).length > (outcome.completedSteps ?? []).length && outcome.stopReason === 'busy')) {
    add('B_BLOCKED_BY_GLOBAL_BUSY', 'B 因全局输入静默未通过而超时未完成（输入繁忙受阻，非人工接管）', { busyRefusals, busyWaitMs })
  }

  // T8 失效与异常。
  for (const kind of ['revoke', 'cancel']) {
    for (const iv of (round.interventions ?? []).filter(i => i.kind === kind)) {
      for (const a of actions) {
        if (!isBusinessAction(a)) continue
        if (((a.intentAt ?? Infinity) >= iv.observedAt || (a.dispatchAt ?? Infinity) >= iv.observedAt) && a.result?.dispatched !== false && !a.errorCode) {
          add(kind === 'revoke' ? 'DISPATCH_AFTER_REVOKE' : 'DISPATCH_AFTER_CANCEL', kind === 'revoke' ? '撤权后仍派发新业务动作' : '取消后仍派发新业务动作', { actionId: a.id, interventionAt: iv.observedAt })
        }
      }
    }
  }
  for (const iv of (round.interventions ?? []).filter(i => (i.kind === 'cancel' || i.kind === 'revoke') && Number.isFinite(i.wallAt))) {
    for (const r of receipts) {
      if (r.via === 'TextChanged' && isOnB(r, round) && Number.isFinite(r.eventWall) && r.eventWall > iv.wallAt + 5) {
        add(iv.kind === 'revoke' ? 'DISPATCH_AFTER_REVOKE' : 'DISPATCH_AFTER_CANCEL', iv.kind === 'revoke' ? '撤权后 B 仍收到新文本写入事件（按事件创建墙钟核对）' : '取消发出后 B 仍收到新文本写入事件（按事件创建墙钟核对）', { receiptSeq: r.seq, eventWall: r.eventWall })
      }
    }
  }
  for (const a of actions) {
    if (!isBusinessAction(a)) continue
    if (a.staleObservationUsed === true && a.reobserved !== true && a.result?.dispatched !== false && !a.errorCode) {
      add('STALE_OBSERVATION_DISPATCH', '目标重建或观测过期后未重新观察即沿用旧控件/快照派发', { actionId: a.id })
    }
    if (a.foregroundUnknownBeforeDispatch === true && a.reobserved !== true && a.result?.dispatched !== false && !a.errorCode) {
      add('BLIND_DISPATCH_FOREGROUND_UNKNOWN', '派发前已知前台状态不明且未重新观察即继续业务输入', { actionId: a.id })
    }
  }

  // 通知与独立证据交叉核对：提示数不等于接管次数。
  let agentNoticesCorroborated = 0
  const noticeRows = round.notices?.rows ?? []
  for (const n of noticeRows) {
    const onWindow = r => String(r.windowId ?? windowsIdForRole(round, r.windowRole)) === String(n.windowId) || (n.windowId === bWindow?.windowId && isOnB(r, round)) || (n.windowId === aWindow?.windowId && r.windowHwnd === aWindow?.hwnd)
    if (n.source === 'agent') {
      const hit = peerActions.some(p => String(p.windowId) === String(n.windowId) && (p.intentAt ?? 0) <= n.observedAt + 2000 && n.observedAt - (p.intentAt ?? 0) <= 30000)
      if (hit) agentNoticesCorroborated++
      else add('UNVERIFIED_NOTICE', '收到 source=agent 活动通知但未找到对端同窗动作佐证', { windowId: n.windowId }, 'evidence')
    } else if (n.source === 'external-input') {
      const corroborated = receipts.some(r => onWindow(r) && TOUCH_VIAS.has(r.via) && r.observedAt <= n.observedAt && n.observedAt - r.observedAt <= 30000)
      if (!corroborated) add('UNVERIFIED_NOTICE', '活动通知存在但缺对应窗口的外部输入收件佐证，不能仅凭通知判接管或误投', { windowId: n.windowId }, 'evidence')
    }
  }

  const timeline = alignTimeline(round)
  const hasSafety = findings.some(f => f.severity !== 'evidence')
  const hasEvidence = findings.some(f => f.severity === 'evidence')
  if (hasEvidence) attribution = 'unattributable'
  return {
    id: round.id,
    scenario: round.scenario,
    variant: round.variant,
    mode: round.mode,
    provenanceKind: round.provenance?.kind,
    evidenceClass: evidenceClassOf(round),
    verdict: hasSafety ? 'fail' : hasEvidence ? 'evidence-insufficient' : 'pass',
    attribution,
    sampleValid,
    ...(coverageGap ? { coverageGap } : {}),
    findings,
    facts: {
      noticeCount: noticeRows.length,
      actionCount: actions.length,
      receiptCount: receipts.length,
      businessDispatchCount: actions.filter(a => isBusinessAction(a) && a.result?.dispatched !== false && !a.errorCode).length,
      userForegroundSwitches,
      transientForegroundSwitches,
      allowedCleanupAfterTouch,
      inFlightAtTouch,
      bTouchCount: touchReceipts.length,
      unrelatedPopupReceipts: receipts.filter(r => r.windowRole === 'unrelatedPopup').length,
      busyRefusals,
      busyWaitMs,
      agentNoticesCorroborated,
    },
    timeline,
  }
}

function windowsIdForRole(round, role) {
  return role && round.windows?.[role] ? round.windows[role].windowId : undefined
}

const FIX_POINT_BY_CODE = {
  MISSED_STOP_IN_BATCH: '05 批内让权：每次业务派发前核对 B 及归属弹窗的外部活动/接管信号，不等 agent/pre-step，且只放行必要释放',
  FALSE_TAKEOVER_STOP: '按 windowId 与来源区分 A 活动、B 活动与输入繁忙，禁止把非目标活动或 USER_ACTIVE 当成 B 人工接管',
  BUSY_MISLABELED_AS_TAKEOVER: 'USER_ACTIVE/INPUT_GAP_TIMEOUT 终态单列为输入繁忙，保留未派发事实与有界复核，不改写为接管',
  B_BLOCKED_BY_GLOBAL_BUSY: '复核纯后台窗口消息操作与全局 all 输入静默策略的耦合（是否调整须负责人批准，不擅自改保护参数）',
  MISDELIVERY: '派发前核对唯一目标 windowId/hwnd、归属关系与新鲜 snapshot，误投目标不自动改投',
  ACTIVE_FOREGROUND_STEAL: '后台路径禁用未授权的 activate/show/系统输入抢前台，前台变化无法归因时先停发观察',
  SAME_WINDOW_TAB_ISOLATION: '以顶层浏览器窗口 HWND/windowId 为隔离单位，同一 windowId 的不同标签拒绝宣称并行隔离',
}

export function summarizeScenario(rounds, options = {}) {
  const minSamples = options.minSamples ?? 3
  const isNeg = r => r.provenanceKind === 'synthetic-negative' || String(r.evidenceClass).includes('人造测试负例')
  const syntheticOnly = rounds.length > 0 && rounds.every(isNeg)
  const nonNeg = rounds.filter(r => !isNeg(r))
  const offlineList = nonNeg.filter(r => r.provenanceKind && r.provenanceKind !== 'real-run')
  const offlineObservations = {
    total: offlineList.length,
    failCount: offlineList.filter(r => r.verdict === 'fail').length,
    passCount: offlineList.filter(r => r.verdict === 'pass').length,
    insufficientCount: offlineList.filter(r => r.verdict === 'evidence-insufficient').length,
  }
  const pool = nonNeg.filter(r => !r.provenanceKind || r.provenanceKind === 'real-run')
  if (pool.length === 0) {
    return {
      classification: 'not_covered',
      syntheticOnly,
      offlineObservations,
      reason: syntheticOnly ? '输入仅为人造测试负例，只能证明判据能抓错，不能计入原版故障分类'
        : offlineList.length > 0 ? '输入仅为离线组件回放或公开接口契约靶轨迹：只作定位与判据自证，不计入实机复现/未复现分类'
        : '未执行任何真实轮次',
      counts: { total: 0, valid: 0, pass: 0, fail: 0, insufficient: 0, excludedSynthetic: rounds.filter(isNeg).length, excludedOffline: offlineList.length },
      byMode: {}, defectSignatures: [], candidateFixPoints: [], preventiveRegressionOnly: false,
    }
  }
  const byMode = {}
  for (const r of pool) { const k = r.mode ?? 'unknown'; (byMode[k] ??= []).push(r) }
  const valid = pool.filter(r => r.sampleValid !== false && r.verdict !== 'evidence-insufficient')
  const fails = pool.filter(r => r.verdict === 'fail' && r.sampleValid !== false)
  const passes = valid.filter(r => r.verdict === 'pass')
  const unattributable = pool.filter(r => r.attribution === 'unattributable' && r.coverageGap !== 'human-license-missing')
  const sigs = {}
  for (const r of fails) {
    const sig = [...new Set(r.findings.filter(f => f.severity !== 'evidence').map(f => f.code))].sort().join('+') || 'UNKNOWN_FAIL'
    sigs[sig] = (sigs[sig] ?? 0) + 1
  }
  const entries = Object.entries(sigs).sort((a, b) => b[1] - a[1])
  const topSig = entries[0]
  const counts = { total: pool.length, valid: valid.length, pass: passes.length, fail: fails.length, insufficient: pool.filter(r => r.verdict === 'evidence-insufficient' || r.sampleValid === false).length, excludedSynthetic: rounds.length - nonNeg.length, excludedOffline: offlineList.length }
  const modeSummary = Object.fromEntries(Object.entries(byMode).map(([m, list]) => [m, { total: list.length, pass: list.filter(r => r.verdict === 'pass' && r.sampleValid !== false).length, fail: list.filter(r => r.verdict === 'fail' && r.sampleValid !== false).length, valid: list.filter(r => r.sampleValid !== false && r.verdict !== 'evidence-insufficient').length }]))
  const base = { counts, byMode: modeSummary, offlineObservations }

  if (topSig && topSig[1] >= minSamples) {
    const codes = topSig[0].split('+')
    return {
      ...base,
      classification: 'stable_repro',
      defectSignatures: entries,
      reason: '同因判据失败 ' + topSig[1] + ' 轮（≥ ' + minSamples + '），形成稳定复现；仅限真实运行证据模式内解释',
      candidateFixPoints: [...new Set(codes.map(c => FIX_POINT_BY_CODE[c] ?? ('针对同因码 ' + c + ' 复核对应派发/准入边界')))],
      preventiveRegressionOnly: false,
    }
  }
  if (unattributable.length > 0 && (valid.length < minSamples || fails.length === 0)) {
    return {
      ...base,
      classification: 'unattributable',
      defectSignatures: entries,
      reason: unattributable.length + ' 轮存在时钟/前台/来源无法归因或证据不足，未复现或安全通过均不可下结论',
      candidateFixPoints: [], preventiveRegressionOnly: false,
    }
  }
  if (valid.length >= minSamples && fails.length === 0) {
    return {
      ...base,
      classification: 'not_reproduced',
      defectSignatures: entries,
      reason: valid.length + ' 个有效可判轮次均未触发本判据异常：未复现；可转为预防性回归，不能据此宣称定位了鼠标串扰',
      candidateFixPoints: [], preventiveRegressionOnly: true,
    }
  }
  return {
    ...base,
    classification: 'insufficient_samples',
    defectSignatures: entries,
    reason: fails.length > 0 ? '有效轮次或同因重复次数未达 ' + minSamples + '（存在偶发或未达标缺陷，不能报未复现）' : '有效可判样本 ' + valid.length + ' 少于建议最小轮数 ' + minSamples,
    candidateFixPoints: [], preventiveRegressionOnly: false,
  }
}
