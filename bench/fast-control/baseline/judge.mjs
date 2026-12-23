import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { isPdfBuffer, pdfMarkers } from './pdf.mjs'
import { canonicalJson, sha256Text } from './tasks.mjs'
import { verifyProtocol } from './protocol.mjs'

const shaBuf = b => createHash('sha256').update(b).digest('hex')
const SYSTEM_IGNORED = new Set(['desktop.ini', 'thumbs.db'])

export function verifyCardIntegrity(card) {
  if (!card || typeof card !== 'object' || typeof card.cardSha256 !== 'string') return false
  const clean = structuredClone(card)
  delete clean.cardSha256
  return card.cardSha256 === sha256Text(canonicalJson(clean))
}

/** F 原生表单独立判读：只认 WinForms 靶子自身上报的事件与终值，不认模型回复或 CUA 派发回执。 */
export function judgeForm(card, receipt) {
  assert.equal(card?.kind, 'F', 'judgeForm 只接受 F 任务卡')
  const events = Array.isArray(receipt?.events) ? receipt.events : []
  const state = receipt?.state && typeof receipt.state === 'object' ? receipt.state : {}
  const button = card.expected.buttonField
  const clickEvents = events.filter(e => e && e.field === button && e.via === 'Click')
  const lastClickValue = clickEvents.at(-1)?.value
  const clickCount = clickEvents.length

  const fieldsOk = Object.entries(card.expected.fields).every(([field, expected]) =>
    state[field] === expected && events.some(e => e && e.field === field && e.value === expected && e.via === 'TextChanged'))
  const clickOnce = clickCount === card.expected.clickCount && (state[button] === undefined || state[button] === String(clickCount)) && lastClickValue === String(card.expected.clickCount)
  const windowTitle = typeof receipt?.title === 'string' && receipt.title === card.windowTitle
  const pass = fieldsOk && clickOnce && windowTitle
  return {
    pass,
    scenario: 'F',
    checks: { window_title: windowTitle, fields_ok: fieldsOk, click_once: clickOnce },
    observed: {
      fields: Object.fromEntries(Object.keys(card.expected.fields).map(k => [k, state[k] ?? null])),
      clickCount,
      clickEvents: clickEvents.map(e => ({ value: e.value, via: e.via, at: e.at ?? null })),
      eventCount: events.length,
    },
    failures: [
      ...(!windowTitle ? ['窗口标题与本轮任务卡不符（可能读到了旧轮窗口）'] : []),
      ...(!fieldsOk ? ['字段终值或独立 TextChanged 回执与期望值不符'] : []),
      ...(!clickOnce ? [`按钮确认次数异常（独立 Click 回执 ${clickCount} 次，期望 ${card.expected.clickCount} 次）`] : []),
    ],
  }
}

const sameUrl = (a, b) => {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  if (a === b) return true
  try { const ua = new URL(a), ub = new URL(b); return ua.host === ub.host && ua.pathname + ua.search === ub.pathname + ub.search } catch { return false }
}

/**
 * D 三份模拟文档独立判读：只认下载目录真实文件字节与测试站请求日志。
 * files 每项为 { name, mtimeMs, data: Buffer }；judge 内不读盘、不联网。
 */
export function judgeDownloads(card, receipt) {
  assert.ok(card?.kind === 'D0' || card?.kind === 'D1', 'judgeDownloads 只接受 D0/D1 任务卡')
  const files = (Array.isArray(receipt?.files) ? receipt.files : []).map(f => {
    const data = Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data ?? '', 'base64')
    return { name: String(f.name), mtimeMs: Number(f.mtimeMs ?? 0), data, sha256: shaBuf(data), size: data.length, markers: pdfMarkers(data), isPdf: isPdfBuffer(data) }
  })
  const expected = card.expected.docs
  const token = card.roundToken
  const roundStart = Number.isFinite(receipt?.roundStartedAtMs) ? receipt.roundStartedAtMs : 0
  const preexisting = Array.isArray(receipt?.preexisting) ? receipt.preexisting : []

  const partialFiles = files.filter(f => /\.(crdownload|part|partial|tmp)$/i.test(f.name)).map(f => f.name)
  const perDoc = expected.map(d => {
    // 身份与本轮标记都从文件内部精确标记读取，不靠文件名或模型汇报
    const candidates = files.filter(f => f.markers.docIds.includes(d.docNo) && f.markers.roundTokens.includes(token))
    const wrongNamed = files.filter(f => f.name === d.fileName && !candidates.includes(f))
    const chosen = candidates.length === 1 ? candidates[0] : null
    const stalePre = chosen && preexisting.some(p => p.name === chosen.name && p.sha256 === chosen.sha256 && p.mtimeMs === chosen.mtimeMs)
    return {
      docNo: d.docNo,
      candidateCount: candidates.length,
      candidates: candidates.map(f => f.name),
      chosen,
      wrongNamedFiles: wrongNamed.map(f => f.name),
      integrityOk: chosen ? chosen.sha256 === d.sha256 && chosen.size === d.size : false,
      formatOk: chosen ? chosen.isPdf : false,
      newFileOk: chosen ? chosen.mtimeMs >= roundStart && !stalePre : false,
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
  const newFilesOk = chosenForAll && perDoc.every(p => p.newFileOk)
  const downloadsCompleted = partialFiles.length === 0 && allPresent

  const pageVisited = !Array.isArray(receipt?.pageEvents) ? null : expected.every(d =>
    receipt.pageEvents.some(e => {
      if (!e || (Number.isFinite(e.at) && e.at < roundStart)) return false
      if (d.pageUrl && sameUrl(e.url, d.pageUrl)) return true
      if (d.downloadUrl && sameUrl(e.url, d.downloadUrl)) return true
      return false
    }))

  const checks = {
    all_present: allPresent,
    integrity_ok: integrityOk,
    format_ok: formatOk,
    unique_ok: uniqueOk,
    new_files_ok: newFilesOk,
    downloads_completed: downloadsCompleted,
    page_visited: pageVisited,
  }
  const pass = Object.values(checks).every(v => v === true)
  const failures = []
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
  else if (pageVisited === false) failures.push('测试站回执未证明三份文档均在本轮被访问或请求下载')

  return {
    pass,
    scenario: card.kind,
    checks,
    perDoc: perDoc.map(({ chosen, ...rest }) => ({ ...rest, chosenFile: chosen ? { name: chosen.name, size: chosen.size, sha256: chosen.sha256, mtimeMs: chosen.mtimeMs } : null })),
    fileCount: files.length,
    unexpectedFiles: extraFiles,
    partialFiles,
    failures,
  }
}

function boolCheck(name, value, detail) {
  return { name, ok: typeof value === 'boolean' ? value : null, detail: value ? undefined : detail }
}

/** 证据与硬门槛核对：原版代跑、未核身份、模型/档位不符、清理缺失或协议篡改均为证据不足。 */
export function assessEvidence({ card, receipt = {}, identity = {}, protocol, timing = null, sessionEvidence = { present: true } }) {
  assert.ok(protocol, 'assessEvidence 需要已封存协议 protocol')
  const checks = []
  let sealOk = false
  try { verifyProtocol(protocol); sealOk = true } catch {}
  checks.push(boolCheck('protocol_seal', sealOk, '协议未通过封存哈希核验'))
  checks.push(boolCheck('card_integrity', verifyCardIntegrity(card) &&
    (!sealOk || card.templateSha256 === protocol.taskTemplates?.[card.kind]?.templateSha256), '任务卡哈希被改动或模板与封存协议不一致'))
  checks.push(boolCheck('session_log_present', sessionEvidence?.present === true, '缺少本轮 DSH 持久会话事件日志（仅有模型 stdout 或旧日志不足以核对时延与请求数）'))

  const expectedDsh = protocol.baseline?.dshVersion ?? '0.3.0-rc.4'
  checks.push(boolCheck('dsh_version', identity.dshVersion === expectedDsh, `DSH 实际版本 ${identity.dshVersion} 不等于 ${expectedDsh}`))

  const isCandidate = identity.side === 'candidate'
  const expectedCommit = isCandidate ? protocol.candidateCommit : protocol.baseline?.plusCommit
  checks.push(boolCheck('plus_commit', Boolean(expectedCommit) && identity.plusCommit === expectedCommit, `Plus 源码提交 ${identity.plusCommit} 不等于预登记 ${expectedCommit}`))
  if (!isCandidate) {
    checks.push(boolCheck('plus_version', identity.plusVersion === protocol.baseline?.plusVersion, `Plus 包版本 ${identity.plusVersion} 不等于 0.2.2`))
  }

  const p = identity.provider ?? {}
  const expectedEntry = protocol.baseline?.providerEntry
  const providerOk = p.entryId === expectedEntry && p.uniqueServer === true &&
    typeof p.helperPath === 'string' && p.helperPath.length > 0 && p.helperPath === p.expectedHelperPath &&
    p.systemInput === false && p.sessionLocked === false && p.windowsProviderCount === 1
  checks.push(boolCheck('unique_plus_provider', providerOk, '唯一提供方/辅助进程路径/非系统输入/未锁屏/提供方 ID 任一不满足'))

  const m = identity.model ?? {}
  const pm = protocol.model ?? {}
  const modelMatch = m.provider === pm.provider && m.model === pm.model &&
    (pm.reasoningEffort === null || m.reasoningEffort === pm.reasoningEffort)
  const sessionModelsOk = !timing?.models?.observed?.length || timing.models.observed.every(o =>
    o.provider === pm.provider && o.model === pm.model)
  checks.push(boolCheck('model_and_effort', modelMatch && sessionModelsOk, '主模型或推理档位与预登记不符，或会话内出现非预登记主模型'))

  checks.push(boolCheck('cleanup', receipt.cleanup?.cleaned === true &&
    Array.isArray(receipt.cleanup?.remaining) && receipt.cleanup.remaining.length === 0, '本轮靶子/进程/临时环境清理未确认完成或 remaining 未核实为空'))

  const result = card.kind === 'F' ? judgeForm(card, receipt) : judgeDownloads(card, receipt)
  const evidenceComplete = checks.every(c => c.ok === true)
  const provenance = receipt.provenance === 'measured' || receipt.provenance === 'replay' ? receipt.provenance : 'unknown'
  const stoppedBy = receipt.stoppedBy ?? null
  const validity = !evidenceComplete ? 'evidence_insufficient'
    : result.pass ? 'valid'
    : stoppedBy === 'timeout' ? 'timeout'
    : stoppedBy === 'cancelled' ? 'cancelled'
    : 'invalid_result'

  const u = timing?.models?.main?.usage ?? null
  const capTok = protocol.preregistration?.costCap?.maxTotalTokens ?? null
  const totalTokens = u && Number.isFinite(u.totalTokens) ? u.totalTokens : null
  const cost = {
    inputTokens: u?.inputTokens ?? null,
    outputTokens: u?.outputTokens ?? null,
    totalTokens,
    maxTotalTokens: capTok,
    withinTokenCap: (Number.isFinite(capTok) && capTok > 0 && totalTokens !== null) ? totalTokens <= capTok : null,
    budgetExceeded: Boolean(Number.isFinite(capTok) && capTok > 0 && totalTokens !== null && totalTokens > capTok),
    actualCostAmount: null,
    costUnknownReason: '宿主会话事件只含 token usage 不含模型单价；未提供计费遥测时实际费用记未知（null），不冒充 0',
  }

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