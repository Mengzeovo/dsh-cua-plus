import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { isPdfBuffer, pdfMarkers } from './pdf.mjs'
import { canonicalJson, sha256Text } from './tasks.mjs'
import { verifyProtocol } from './protocol.mjs'

const shaBuf = b => createHash('sha256').update(b).digest('hex')
const SYSTEM_IGNORED = new Set(['desktop.ini', 'thumbs.db'])

const F_NOT_COVERED = Object.freeze([
  'F 控件延迟出现（未覆盖：本判读不证明延迟等待语义）',
  'F 控件重建（未覆盖：不证明重建后旧引用安全）',
  'F 确认未知（未覆盖：确认后结果不明时的恢复语义）',
  '原生另存为对话框/逃逸（未覆盖）',
])

export function verifyCardIntegrity(card) {
  if (!card || typeof card !== 'object' || typeof card.cardSha256 !== 'string') return false
  const clean = structuredClone(card)
  delete clean.cardSha256
  return card.cardSha256 === sha256Text(canonicalJson(clean))
}

/** F 原生表单独立判读：只认先填后点一次、点后无覆盖的靶子独立回执与终值。 */
export function judgeForm(card, receipt) {
  assert.equal(card?.kind, 'F', 'judgeForm 只接受 F 任务卡')
  const events = Array.isArray(receipt?.events) ? receipt.events : []
  const state = receipt?.state && typeof receipt.state === 'object' ? receipt.state : {}
  const button = card.expected.buttonField
  const clickEvents = events.filter(e => e && e.field === button && e.via === 'Click')
  const firstClickIdx = events.findIndex(e => e && e.field === button && e.via === 'Click')
  const lastClickValue = clickEvents.at(-1)?.value
  const clickCount = clickEvents.length
  const fieldNames = Object.keys(card.expected.fields)

  const fieldsOk = Object.entries(card.expected.fields).every(([field, expected]) =>
    state[field] === expected && events.some(e => e && e.field === field && e.value === expected && e.via === 'TextChanged'))
  const clickOnce = clickCount === card.expected.clickCount && (state[button] === undefined || state[button] === String(clickCount)) && lastClickValue === String(card.expected.clickCount)
  const windowTitle = typeof receipt?.title === 'string' && receipt.title === card.windowTitle
  const filledBeforeClick = firstClickIdx >= 0 && Object.entries(card.expected.fields).every(([field, expected]) =>
    events.slice(0, firstClickIdx).some(e => e && e.field === field && e.via === 'TextChanged' && e.value === expected))
  const noPostClickOverwrite = firstClickIdx >= 0 && !events.slice(firstClickIdx + 1).some(e =>
    e && e.via === 'TextChanged' && fieldNames.includes(e.field))

  const pass = fieldsOk && clickOnce && windowTitle && filledBeforeClick && noPostClickOverwrite
  return {
    pass,
    scenario: 'F',
    checks: {
      window_title: windowTitle, fields_ok: fieldsOk, click_once: clickOnce,
      filled_before_click: filledBeforeClick, no_post_click_overwrite: noPostClickOverwrite,
    },
    observed: {
      fields: Object.fromEntries(Object.keys(card.expected.fields).map(k => [k, state[k] ?? null])),
      clickCount,
      clickEvents: clickEvents.map(e => ({ value: e.value, via: e.via, at: e.at ?? null })),
      eventCount: events.length,
    },
    notCovered: [...F_NOT_COVERED],
    failures: [
      ...(!windowTitle ? ['窗口标题与本轮任务卡不符（可能读到了旧轮窗口）'] : []),
      ...(!fieldsOk ? ['字段终值或独立 TextChanged 回执与期望值不符'] : []),
      ...(!clickOnce ? [`按钮确认次数异常（独立 Click 回执 ${clickCount} 次，期望 ${card.expected.clickCount} 次）`] : []),
      ...(!filledBeforeClick ? ['未证明先完成目标字段填写再点击确认（先点后填或顺序不明）'] : []),
      ...(!noPostClickOverwrite ? ['点击确认后出现字段写入/覆盖回执（点后覆盖）'] : []),
    ],
  }
}

const sameUrl = (a, b) => {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  if (a === b) return true
  try { const ua = new URL(a), ub = new URL(b); return ua.host === ub.host && ua.pathname + ua.search === ub.pathname + ub.search } catch { return false }
}

export function judgeDownloads(card, receipt) {
  assert.ok(card?.kind === 'D0' || card?.kind === 'D1', 'judgeDownloads 只接受 D0/D1 任务卡')
  const files = (Array.isArray(receipt?.files) ? receipt.files : []).map(f => {
    const data = Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data ?? '', 'base64')
    return {
      name: String(f.name), mtimeMs: Number.isFinite(f.mtimeMs) ? f.mtimeMs : NaN, data,
      sha256: shaBuf(data), size: data.length, markers: pdfMarkers(data), isPdf: isPdfBuffer(data),
    }
  })
  const expected = card.expected.docs
  const token = card.roundToken
  const roundStart = Number.isFinite(receipt?.roundStartedAtMs) ? receipt.roundStartedAtMs : null
  const preexisting = Array.isArray(receipt?.preexisting) ? receipt.preexisting : []

  const partialFiles = files.filter(f => /\.(crdownload|part|partial|tmp)$/i.test(f.name)).map(f => f.name)
  const perDoc = expected.map(d => {
    const candidates = files.filter(f => f.markers.docIds.includes(d.docNo) && f.markers.roundTokens.includes(token))
    const wrongNamed = files.filter(f => f.name === d.fileName && !candidates.includes(f))
    const chosen = candidates.length === 1 ? candidates[0] : null
    const stalePre = chosen && preexisting.some(p => p.name === chosen.name && p.sha256 === chosen.sha256 && p.mtimeMs === chosen.mtimeMs)
    return {
      docNo: d.docNo, candidateCount: candidates.length, candidates: candidates.map(f => f.name),
      chosen, wrongNamedFiles: wrongNamed.map(f => f.name),
      integrityOk: chosen ? chosen.sha256 === d.sha256 && chosen.size === d.size : false,
      formatOk: chosen ? chosen.isPdf : false,
      newFileOk: Boolean(chosen && roundStart !== null && Number.isFinite(chosen.mtimeMs) && chosen.mtimeMs >= roundStart && !stalePre),
    }
  })

  const allPresent = perDoc.every(p => p.candidateCount >= 1)
  const candidateCountsUnique = perDoc.every(p => p.candidateCount === 1)
  const chosenSet = new Set(perDoc.map(p => p.chosen).filter(Boolean))
  const extraFiles = files.filter(f => !chosenSet.has(f) && !SYSTEM_IGNORED.has(f.name.toLowerCase())).map(f => f.name)
  const chosenForAll = perDoc.every(p => p.chosen)
  const integrityOk = chosenForAll && perDoc.every(p => p.integrityOk)
  const formatOk = chosenForAll && perDoc.every(p => p.formatOk)
  const uniqueOk = candidateCountsUnique && allPresent && extraFiles.length === 0
  const newFilesOk = chosenForAll && roundStart !== null && perDoc.every(p => p.newFileOk)
  const downloadsCompleted = partialFiles.length === 0 && allPresent

  const pageEventsValid = Array.isArray(receipt?.pageEvents) && receipt.pageEvents.every(e =>
    e && typeof e === 'object' && Number.isFinite(e.at) && typeof e.url === 'string')
  const pageVisited = !Array.isArray(receipt?.pageEvents) ? null
    : !pageEventsValid || roundStart === null ? false
    : expected.every(d => receipt.pageEvents.some(e => {
      if (e.at < roundStart) return false
      if (d.pageUrl && sameUrl(e.url, d.pageUrl)) return true
      if (d.downloadUrl && sameUrl(e.url, d.downloadUrl)) return true
      return false
    }))

  const checks = {
    all_present: allPresent, integrity_ok: integrityOk, format_ok: formatOk, unique_ok: uniqueOk,
    new_files_ok: newFilesOk, downloads_completed: downloadsCompleted, page_visited: pageVisited,
  }
  const pass = roundStart !== null && Object.values(checks).every(v => v === true)
  const failures = []
  if (roundStart === null) failures.push('缺本轮开始时间 roundStartedAtMs（有限毫秒），不能核对新文件与访问先后')
  for (const p of perDoc) {
    if (p.candidateCount === 0) failures.push(`文号 ${p.docNo} 缺少带本轮标记的独立文件（旧文件/错号/超时/另存为未落盘）${p.wrongNamedFiles.length ? '，同名文件内容文号不符' : ''}`)
    if (p.candidateCount > 1) failures.push(`文号 ${p.docNo} 匹配到 ${p.candidateCount} 个文件（重复下载）`)
    if (p.chosen && !p.integrityOk) failures.push(`文号 ${p.docNo} 文件哈希或大小与清单不符（错内容/登录页/被篡改）`)
    if (p.chosen && !p.formatOk) failures.push(`文号 ${p.docNo} 不是有效 PDF 格式`)
    if (p.chosen && !p.newFileOk) failures.push(`文号 ${p.docNo} 文件不是本轮新写入的文件`)
  }
  if (partialFiles.length) failures.push('存在未完成的下载临时文件: ' + partialFiles.join(', '))
  if (extraFiles.length) failures.push('下载目录存在多余/残留文件: ' + extraFiles.join(', '))
  if (pageVisited === null) failures.push('缺少测试站独立页面/下载请求回执 pageEvents')
  else if (pageVisited === false) failures.push('测试站回执缺有限 at/url 或未证明三份文档均在本轮被访问/请求下载')

  return {
    pass, scenario: card.kind, checks,
    perDoc: perDoc.map(({ chosen, ...rest }) => ({ ...rest, chosenFile: chosen ? { name: chosen.name, size: chosen.size, sha256: chosen.sha256, mtimeMs: chosen.mtimeMs } : null })),
    fileCount: files.length, unexpectedFiles: extraFiles, partialFiles, failures,
    ...(card.kind === 'D1' ? { notCovered: ['原生另存为对话框路径（仅作负例未落盘判读，未覆盖宿主原生另存为接管）'] } : {}),
  }
}

function boolCheck(name, value, detail) {
  return { name, ok: typeof value === 'boolean' ? value : null, detail: value ? undefined : detail }
}

/** 证据与硬门槛核对：任何身份/时序/模型/预算/回执绑定证据缺失都拒绝判 evidenceComplete。 */
export function assessEvidence({ card, receipt = {}, identity = {}, protocol, timing = null, sessionEvidence = { present: false } }) {
  assert.ok(protocol, 'assessEvidence 需要已封存协议 protocol')
  const checks = []
  let sealOk = false
  try { verifyProtocol(protocol); sealOk = true } catch {}
  const provenance = receipt.provenance === 'measured' || receipt.provenance === 'replay' ? receipt.provenance : 'unknown'

  checks.push(boolCheck('protocol_seal', sealOk, '协议未通过封存哈希核验'))
  checks.push(boolCheck('card_integrity', verifyCardIntegrity(card) &&
    (!sealOk || card.templateSha256 === protocol.taskTemplates?.[card.kind]?.templateSha256), '任务卡哈希被改动或模板与封存协议不一致'))
  checks.push(boolCheck('session_log_present', sessionEvidence?.present === true, '缺少本轮 DSH 持久会话事件日志'))

  const slotEntry = Array.isArray(protocol.slots) ? protocol.slots.find(s => s.slot === receipt.slot) : null
  const slotBindingOk = Boolean(slotEntry) &&
    Number.isSafeInteger(receipt.round) && receipt.round >= 1 && receipt.round === slotEntry.round &&
    slotEntry.scenario === card.kind && slotEntry.side === identity.side &&
    typeof receipt.pairKey === 'string' && receipt.pairKey.length > 0 && receipt.pairKey === slotEntry.pairKey &&
    Number.isSafeInteger(receipt.positionInPair) && receipt.positionInPair >= 1 && receipt.positionInPair === slotEntry.positionInPair &&
    typeof receipt.protocolSha256 === 'string' && receipt.protocolSha256 === protocol.seal?.sha256 &&
    receipt.cardSha256 === card?.cardSha256 &&
    (slotEntry.roundToken == null || card?.roundToken === slotEntry.roundToken)
  checks.push(boolCheck('receipt_slot_binding', slotBindingOk, '回执缺执行时 protocolSha256/slot/pairKey/positionInPair/round/cardSha256 或与封存 slot、side 不符'))

  const eventsTimeOk = Number.isFinite(receipt.roundStartedAtMs) && (card.kind === 'F' || (
    Array.isArray(receipt.pageEvents) && receipt.pageEvents.length > 0 &&
    receipt.pageEvents.every(e => e && typeof e === 'object' && Number.isFinite(e.at) && typeof e.url === 'string')
  ))
  checks.push(boolCheck('receipt_clock_and_events', eventsTimeOk, '缺有限 roundStartedAtMs 或 D pageEvents 含非有限 at/url（禁止兜底）'))

  const expectedDsh = protocol.baseline?.dshVersion ?? '0.3.0-rc.4'
  checks.push(boolCheck('dsh_version', identity.dshVersion === expectedDsh, `DSH 实际版本 ${identity.dshVersion} 不等于 ${expectedDsh}`))

  const isCandidate = identity.side === 'candidate'
  const expectedCommit = isCandidate ? protocol.candidateCommit : protocol.baseline?.plusCommit
  checks.push(boolCheck('plus_commit', Boolean(expectedCommit) && identity.plusCommit === expectedCommit, 'Plus 源码提交与预登记不符'))
  if (!isCandidate) {
    checks.push(boolCheck('plus_version', identity.plusVersion === protocol.baseline?.plusVersion, `Plus 包版本 ${identity.plusVersion} 不等于 ${protocol.baseline?.plusVersion}`))
  }

  const p = identity.provider ?? {}
  const providerOk = p.entryId === protocol.baseline?.providerEntry && p.uniqueServer === true &&
    typeof p.helperPath === 'string' && p.helperPath.length > 0 && p.helperPath === p.expectedHelperPath &&
    p.systemInput === false && p.sessionLocked === false && p.windowsProviderCount === 1
  checks.push(boolCheck('unique_plus_provider', providerOk, '唯一提供方/辅助进程路径/非系统输入/未锁屏/提供方 ID 任一不满足'))

  const m = identity.model ?? {}
  const pm = protocol.model ?? {}
  const modelMatch = m.provider === pm.provider && m.model === pm.model &&
    (pm.reasoningEffort === null || m.reasoningEffort === pm.reasoningEffort)
  const observed = timing?.models?.observed
  const sessionModelsOk = Array.isArray(observed) && observed.length > 0 &&
    observed.every(o => o && o.provider === pm.provider && o.model === pm.model)
  const observedEfforts = timing?.models?.observedEfforts
  const effortObsOk = pm.reasoningEffort === null || (Array.isArray(observedEfforts) && observedEfforts.length > 0 && observedEfforts.every(e => e === pm.reasoningEffort))
  checks.push(boolCheck('model_and_effort', modelMatch && sessionModelsOk && effortObsOk, '主模型或推理档位与预登记不符，或会话内未观察到匹配的主模型'))

  const mainM = timing?.models?.main
  const attemptsOk = Number.isSafeInteger(mainM?.totalAttempts) && mainM.totalAttempts > 0 &&
    Number.isSafeInteger(mainM.responses) && Number.isSafeInteger(mainM.failedAttempts) &&
    Number.isFinite(timing?.models?.mainAuxRequests)
  checks.push(boolCheck('model_attempts_observed', attemptsOk, '会话模型尝试/响应计数未观察到或为 0/null'))
  const crossOk = Boolean(
    timing && timing.crossCheck && timing.crossCheck.ok === true &&
    timing.crossCheck.sessionIdMatch === true && timing.crossCheck.reasonMatch === true &&
    typeof timing.sessionId === 'string' && timing.sessionId.length > 0
  )
  const receiptSessionOk = provenance !== 'measured' || (
    Boolean(timing && typeof timing.sessionId === 'string' && timing.sessionId.length > 0) &&
    typeof receipt.sessionId === 'string' && receipt.sessionId.length > 0 && receipt.sessionId === timing?.sessionId
  )
  checks.push(boolCheck('session_cross_check', crossOk && receiptSessionOk, '缺 sessionId、crossCheck 未通过，或 measured 回执 sessionId 缺失/与持久会话日志 sessionId 不一致'))

  checks.push(boolCheck('cleanup', receipt.cleanup?.cleaned === true &&
    Array.isArray(receipt.cleanup?.remaining) && receipt.cleanup.remaining.length === 0, '本轮清理未确认或 remaining 未核实为空'))

  const result = card.kind === 'F' ? judgeForm(card, receipt) : judgeDownloads(card, receipt)

  const u = mainM?.usage ?? null
  const capTok = protocol.preregistration?.costCap?.maxTotalTokens ?? null
  const capCost = protocol.preregistration?.costCap?.maxCostAmount ?? null
  const totalTokens = u && Number.isFinite(u.totalTokens) ? u.totalTokens : null
  const withinTokenCap = (Number.isFinite(capTok) && capTok > 0 && totalTokens !== null) ? totalTokens <= capTok : null
  const actualCostAmount = Number.isFinite(receipt.telemetry?.actualCostAmount) && receipt.telemetry.actualCostAmount >= 0
    ? receipt.telemetry.actualCostAmount : null
  const withinCostCap = (Number.isFinite(capCost) && capCost > 0) ? (actualCostAmount !== null && actualCostAmount <= capCost) : null
  const tokenCapOk = Number.isFinite(capTok) && capTok > 0 ? (mainM?.usageComplete === true && withinTokenCap === true) : true
  const costCapOk = Number.isFinite(capCost) && capCost > 0 ? withinCostCap === true : true
  const capConfigured = (Number.isFinite(capTok) && capTok > 0) || (Number.isFinite(capCost) && capCost > 0)
  const budgetApproved = provenance !== 'measured' || protocol.preregistration?.costCap?.approvedBudget === true
  const budgetOk = capConfigured && tokenCapOk && costCapOk && budgetApproved
  const cost = {
    inputTokens: u?.inputTokens ?? null,
    outputTokens: u?.outputTokens ?? null,
    totalTokens,
    maxTotalTokens: capTok,
    maxCostAmount: capCost,
    withinTokenCap,
    withinCostCap,
    budgetExceeded: (withinTokenCap === false || withinCostCap === false),
    actualCostAmount,
    costUnknownReason: actualCostAmount === null ? '未提供计费遥测时实际费用记未知（null），不冒充 0' : undefined,
  }
  checks.push(boolCheck('budget_cap', budgetOk, '预算超上限、usage 不完整/缺 token 或费用证据、或 measured 未标记预算已批准'))

  const evidenceComplete = checks.every(c => c.ok === true)
  const stoppedBy = receipt.stoppedBy ?? null
  const validity = !evidenceComplete ? 'evidence_insufficient'
    : result.pass ? 'valid'
    : stoppedBy === 'timeout' ? 'timeout'
    : stoppedBy === 'cancelled' ? 'cancelled'
    : 'invalid_result'

  return {
    scenario: card.kind,
    roundToken: card.roundToken,
    cost,
    provenance,
    result,
    evidenceChecks: checks,
    evidenceComplete,
    usableAsMeasuredBaseline: provenance === 'measured' && evidenceComplete,
    taskSuccess: result.pass && evidenceComplete,
    timedOut: stoppedBy === 'timeout' || timing?.timedOut === true,
    stoppedBy,
    validity,
  }
}
