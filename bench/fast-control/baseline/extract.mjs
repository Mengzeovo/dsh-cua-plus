import { zstdDecompressSync } from 'node:zlib'

const ZSTD_MAGIC = 0xFD2FB528
const isSkippable = m => m >= 0x184D2A50 && m <= 0x184D2A5F

/** 逐帧精确遍历 zstd 帧边界（不按魔数盲切，防压缩负载内出现魔数），支持 DSH session.v4.jsonl.zstd 追加多帧。 */
export function decompressZstdFrames(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) throw new Error('zstd 输入过短')
  const parts = []
  let off = 0
  while (off < buf.length) {
    if (off + 8 > buf.length) throw new Error('截断的 zstd 帧头')
    const magic = buf.readUInt32LE(off)
    if (isSkippable(magic)) { off += 8 + buf.readUInt32LE(off + 4); continue }
    if (magic !== ZSTD_MAGIC) throw new Error('非法 zstd 魔数 0x' + magic.toString(16) + ' @' + off)
    const start = off
    off += 4
    const fhd = buf[off++]
    const fcsFlag = fhd >> 6
    const single = (fhd >> 5) & 1
    const checksum = (fhd >> 2) & 1
    const dictFlag = fhd & 3
    if (!single) off += 1
    off += [0, 1, 2, 4][dictFlag]
    off += fcsFlag === 0 ? (single ? 1 : 0) : (1 << fcsFlag)
    if (off > buf.length) throw new Error('截断的 zstd 帧参数')
    let last = false
    while (!last) {
      if (off + 3 > buf.length) throw new Error('截断的 zstd 块头')
      const bh = buf[off] | (buf[off + 1] << 8) | (buf[off + 2] << 16)
      off += 3
      last = (bh & 1) === 1
      const type = (bh >> 1) & 3
      const size = bh >>> 3
      if (type === 0 || type === 2) off += size
      else if (type === 1) off += 1
      else throw new Error('非法 zstd 块类型')
    }
    if (checksum) off += 4
    if (off > buf.length) throw new Error('截断的 zstd 块数据')
    parts.push(zstdDecompressSync(buf.subarray(start, off)))
  }
  return Buffer.concat(parts)
}

export function decodeSessionText(input) {
  if (Buffer.isBuffer(input)) {
    if (input.length >= 4 && input.readUInt32LE(0) === ZSTD_MAGIC) return decompressZstdFrames(input).toString('utf8')
    if (input.length >= 4 && isSkippable(input.readUInt32LE(0))) return decompressZstdFrames(input).toString('utf8')
    return input.toString('utf8')
  }
  if (typeof input === 'string') return input
  throw new Error('会话日志输入必须是 Buffer、字符串或事件数组')
}

export function parseSessionLog(input) {
  if (Array.isArray(input)) {
    const arr = input
    if (arr[0]?.type === 'session' && ('version' in arr[0] || 'createdAt' in arr[0])) {
      const { type, version, id, createdAt, cwd, agentPreset, ...rest } = arr[0]
      return { format: 'session-v4', header: arr[0], events: arr.slice(1) }
    }
    return { format: 'session-v4', header: null, events: arr }
  }
  const text = decodeSessionText(input).trim()
  if (!text) return { format: 'session-v4', header: null, events: [] }
  if (text.startsWith('[')) return parseSessionLog(JSON.parse(text))
  const rows = text.split(/\r?\n/).filter(l => l.trim()).map(l => JSON.parse(l))
  const first = rows[0]
  if (first?.type === 'session' && ('version' in first || 'createdAt' in first)) {
    return { format: 'session-v4', header: first, events: rows.slice(1) }
  }
  if (first?.type === 'session' && 'sessionId' in first) return { format: 'headless-json', header: first, events: rows }
  if (first && ['tool_call', 'status', 'final', 'thinking', 'text', 'error'].includes(first.type)) {
    return { format: 'headless-json', header: null, events: rows }
  }
  return { format: 'session-v4', header: null, events: rows }
}

export const READ_METHODS = new Set([
  'getCapabilities', 'listApps', 'findApps', 'getApp', 'listWindows', 'getWindows',
  'getState', 'getAccessibilityTree', 'listActions', 'getActionSchema', 'permissionStatus',
  'applicationIcons', 'getHeldInputs',
])
export const SCREENSHOT_METHODS = new Set(['screenshot', 'getScreenshot'])
export const ACTION_METHODS = new Set([
  'launchApp', 'activate', 'show', 'performAction', 'invoke', 'setValue', 'selectText',
  'typeText', 'paste', 'pressKey', 'sendKeyEvent', 'toggleMouse', 'mouseMove', 'click', 'scroll', 'drag',
])

export function classifyMethod(method) {
  if (READ_METHODS.has(method)) return 'status-read'
  if (SCREENSHOT_METHODS.has(method)) return 'screenshot'
  if (ACTION_METHODS.has(method)) return 'action'
  return 'other'
}

const textBytesOfContent = content => {
  if (!Array.isArray(content)) return null
  let sum = 0
  for (const c of content) {
    if (c && c.type === 'text' && typeof c.text === 'string') sum += Buffer.byteLength(c.text, 'utf8')
  }
  return sum
}

function parseArgs(raw) {
  if (raw && typeof raw === 'object') return raw
  if (typeof raw === 'string') { try { return JSON.parse(raw) } catch { return {} } }
  return {}
}

function mergeIntervals(list) {
  const sorted = list.filter(i => Number.isFinite(i[0]) && Number.isFinite(i[1]) && i[1] >= i[0])
    .map(i => [i[0], i[1]]).sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const out = []
  for (const [s, e] of sorted) {
    if (out.length && s <= out.at(-1)[1]) out.at(-1)[1] = Math.max(out.at(-1)[1], e)
    else out.push([s, e])
  }
  return out
}

const sumLen = list => list.reduce((s, [a, b]) => s + (b - a), 0)

function subtractIntervals(base, minus) {
  let cur = base
  for (const [ms, me] of minus) {
    const next = []
    for (const [bs, be] of cur) {
      if (me <= bs || ms >= be) { next.push([bs, be]); continue }
      if (ms > bs) next.push([bs, Math.min(ms, be)])
      if (me < be) next.push([Math.max(me, bs), be])
    }
    cur = next
  }
  return mergeIntervals(cur)
}

function streamTimes(stream) {
  const times = []
  if (Array.isArray(stream)) {
    for (const e of stream) {
      if (Number.isFinite(e?.time)) times.push(e.time)
      if (Number.isFinite(e?.time0)) {
        times.push(e.time0)
        let acc = e.time0
        if (Array.isArray(e.dt)) { for (const d of e.dt) { acc += d; times.push(acc) } }
      }
    }
  }
  return times
}

function streamFinishTime(stream) {
  if (!Array.isArray(stream)) return null
  let t = null
  for (const e of stream) {
    if (e?.type === 'chunk' && e.chunk?.type === 'finish' && Number.isFinite(e.time)) t = e.time
  }
  return t
}

function usageFromStream(stream) {
  if (!Array.isArray(stream)) return undefined
  for (let i = stream.length - 1; i >= 0; i--) {
    const c = stream[i]?.chunk
    if (c?.type === 'usage' && c.usage) return c.usage
  }
  return undefined
}

function emptyCua() {
  return {
    calls: 0, reads: 0, statusReads: 0, screenshots: 0, actions: 0, other: 0,
    byMethod: {}, actionMethods: {}, unknownMethods: [],
    statusReadTextBytes: null, statusReadTextBytesLowerBound: 0, statusReadTextBytesComplete: true,
    totalDurationMs: null, foregroundChangedTrue: 0,
    errors: 0,
  }
}

function summarizeCuaCalls(calls) {
  const out = emptyCua()
  const unknown = new Set()
  let knownReadBytes = 0
  let allSizesKnown = true
  const intervals = []
  let allClosed = true
  for (const c of calls) {
    out.calls++
    if (c.kind === 'status-read') { out.reads++; out.statusReads++ }
    else if (c.kind === 'screenshot') { out.reads++; out.screenshots++ }
    else if (c.kind === 'action') { out.actions++; out.actionMethods[c.method] = (out.actionMethods[c.method] ?? 0) + 1 }
    else { out.other++; unknown.add(String(c.method)) }
    out.byMethod[c.method] = (out.byMethod[c.method] ?? 0) + 1
    if (c.isError) out.errors++
    if (c.kind === 'status-read' || c.kind === 'screenshot') {
      if (Number.isFinite(c.textBytes)) {
        knownReadBytes += c.textBytes
        out.statusReadTextBytesLowerBound += c.textBytes
      } else allSizesKnown = false
    }
    if (Number.isFinite(c.startMs) && Number.isFinite(c.endMs)) intervals.push([c.startMs, c.endMs])
    else allClosed = false
    if (c.foregroundChanged === true) out.foregroundChangedTrue++
  }
  out.unknownMethods = [...unknown]
  out.statusReadTextBytes = allSizesKnown ? knownReadBytes : null
  out.statusReadTextBytesComplete = allSizesKnown
  out.totalDurationMs = allClosed && calls.length > 0 ? sumLen(mergeIntervals(intervals)) : (calls.length === 0 ? 0 : null)
  return out
}

function detectForeground(content) {
  if (!Array.isArray(content)) return null
  for (const c of content) {
    if (c?.type !== 'text' || typeof c.text !== 'string') continue
    if (/"foregroundChanged"\s*:\s*true/.test(c.text)) return true
    try { const o = JSON.parse(c.text); if (o && o.foregroundChanged === true) return true } catch {}
  }
  return false
}

function analyzeSession(parsed, options) {
  const ev = parsed.events.filter(e => e && typeof e.type === 'string').sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0) || (a.time ?? 0) - (b.time ?? 0))
  const notes = []
  const turnStarts = ev.filter(e => e.type === 'turn/start')
  const turnEnds = ev.filter(e => e.type === 'turn/end')
  const firstTurn = turnStarts[0] ?? null
  const taskTurnId = firstTurn?.data?.turn ?? null
  // 端到端只认对应的 turn/start 与同一 turn 的 turn/end，绝不拿外部 roundEndedAtMs 兜底补齐。
  const correspondingEnd = taskTurnId !== null ? (turnEnds.find(x => x.data?.turn === taskTurnId) ?? null) : null
  const startMs = Number.isFinite(firstTurn?.time) ? firstTurn.time : null
  const endMs = Number.isFinite(correspondingEnd?.time) ? correspondingEnd.time : null
  const externalWallMs = Number.isFinite(options.roundStartedAtMs) && Number.isFinite(options.roundEndedAtMs)
    ? Math.max(0, options.roundEndedAtMs - options.roundStartedAtMs) : null
  const turnReason = correspondingEnd?.data?.reason ?? null
  const completedTurn = turnReason?.kind === 'completed'
  const timedOut = options.timedOut === true || turnReason?.kind === 'timeout' || turnReason?.kind === 'timed_out'
  const timingsAvailable = Number.isFinite(startMs) && ev.some(e => Number.isFinite(e.time))
  const observedWallMs = Number.isFinite(startMs) ? Math.max(0, Math.max(startMs, ...ev.map(e => Number.isFinite(e.time) ? e.time : startMs)) - startMs) : null
  const endToEndMs = Number.isFinite(startMs) && Number.isFinite(endMs) ? Math.max(0, endMs - startMs) : null

  // 模型步骤与请求统计
  const stepsMap = new Map()
  const stepKey = (turn, step) => turn + ':' + step
  const getStep = (turn, step) => {
    const k = stepKey(turn, step)
    if (!stepsMap.has(k)) stepsMap.set(k, { turn, step, startMs: null, endMs: null, attempts: [], committed: null, toolCallsList: [], toolIntervals: [] })
    return stepsMap.get(k)
  }
  for (const e of ev) {
    if (e.type === 'step/start') getStep(e.data?.turn, e.data?.step).startMs = e.time ?? null
    else if (e.type === 'step/end') { const s = getStep(e.data?.turn, e.data?.step); s.endMs = e.time ?? null }
    else if (e.type === 'assistant/attempt') getStep(e.data?.turn, e.data?.step).attempts.push(e)
    else if (e.type === 'assistant/message') {
      const s = getStep(e.data?.turn, e.data?.step)
      s.committed = e
      for (const c of e.data?.message?.content ?? []) if (c?.type === 'tool-call') s.toolCallsList.push(c)
    }
  }

  let responses = 0, failedAttempts = 0, retries = 0, titleRequests = 0, compactionStarts = 0
  const usageSum = { inputTokens: 0, outputTokens: 0, totalTokens: 0 }
  let usageComplete = true, usageReported = 0
  const modelKeys = new Map()
  const observedModels = []
  let headerConfig = null
  const observedEfforts = new Set()
  for (const e of ev) {
    if (e.type === 'request/header' && e.data?.header?.config) {
      headerConfig = e.data.header.config
      const eff = headerConfig.reasoningEffort ?? headerConfig.effort
      if (typeof eff === 'string' && eff) observedEfforts.add(eff)
    }
    if (e.type === 'llm/retry') retries++
    if (e.type === 'session/title-llm-request') titleRequests++
    if (e.type === 'compaction/start') compactionStarts++
    const u = e.type === 'assistant/message' ? (e.data?.usage ?? usageFromStream(e.data?.stream))
      : e.type === 'assistant/attempt' ? (e.data?.usage ?? usageFromStream(e.data?.stream)) : undefined
    if (e.type === 'assistant/message' || e.type === 'assistant/attempt') {
      usageReported++
      if (u) {
        for (const k of Object.keys(usageSum)) if (Number.isFinite(u[k])) usageSum[k] += u[k]
      } else usageComplete = false
    }
    if (e.type === 'assistant/message') {
      responses++
      const src = e.data?.message?.source
      if (src?.provider && src?.model) {
        const mk = src.provider + '/' + src.model
        modelKeys.set(mk, (modelKeys.get(mk) ?? 0) + 1)
        if (!observedModels.some(o => o.provider === src.provider && o.model === src.model)) observedModels.push({ provider: src.provider, model: src.model })
      }
    }
    if (e.type === 'assistant/attempt') failedAttempts++
  }

  // 工具与审批区间
  const toolCallsById = new Map()
  const ptcStarts = new Map()
  const toolIntervals = []
  const cuaRaw = []
  let unclosedTools = 0, allToolClosed = true
  const approvalIntervals = []
  const approvalsOpen = new Map()
  let approvalsAsked = 0, approvalsDecided = 0

  for (const e of ev) {
    if (e.type === 'tool/call') {
      const d = e.data ?? {}
      toolCallsById.set(d.callId, { startMs: e.time ?? null, endMs: null, name: d.name, args: parseArgs(d.arguments), content: null, isError: false, stepTurn: d.turn, step: d.step })
      if (d.name === 'cua') {
        // 直接 cua 工具调用
      }
    } else if (e.type === 'tool/result') {
      const d = e.data ?? {}
      const id = d.toolCallId ?? d.message?.toolCallId
      const t = toolCallsById.get(id)
      if (t && t.endMs === null) {
        t.endMs = e.time ?? null
        t.content = d.message?.content ?? d.content ?? null
        t.isError = d.message?.isError === true || d.isError === true
        if (Number.isFinite(t.startMs) && Number.isFinite(t.endMs)) toolIntervals.push([t.startMs, t.endMs])
        else { allToolClosed = false }
      }
    } else if (e.type === 'tool/ptc-dispatch-start') {
      ptcStarts.set(e.data?.subCallId, { time: e.time ?? null, data: e.data })
    } else if (e.type === 'tool/ptc-dispatch') {
      const d = e.data ?? {}
      const st = ptcStarts.get(d.subCallId)
      ptcStarts.delete(d.subCallId)
      const sMs = st?.time ?? null, eMs = e.time ?? null
      if (Number.isFinite(sMs) && Number.isFinite(eMs)) toolIntervals.push([sMs, eMs])
      else allToolClosed = false
      if (d.name === 'cua') {
        const args = d.arguments ?? st?.data?.arguments ?? {}
        cuaRaw.push({ method: args.method ?? 'unknown', startMs: sMs, endMs: eMs, content: d.content ?? null, isError: d.isError === true, fromPtc: true })
      }
    } else if (e.type === 'approval/asked') {
      approvalsAsked++
      approvalsOpen.set(e.data?.id ?? e.data?.approvalId ?? ('seq' + e.seq), e.time ?? null)
    } else if (e.type === 'approval/decided') {
      approvalsDecided++
      const k = e.data?.id ?? e.data?.approvalId
      const t0 = k !== undefined ? approvalsOpen.get(k) : approvalsOpen.values().next().value
      if (k !== undefined) approvalsOpen.delete(k)
      else approvalsOpen.delete(approvalsOpen.keys().next().value)
      if (Number.isFinite(t0) && Number.isFinite(e.time)) approvalIntervals.push([t0, e.time])
    }
  }
  // 剩余未配对 ptc-dispatch-start 计入未闭合工具；只有 cua 名称的进入 CUA 未闭合统计
  for (const [, st] of ptcStarts) {
    unclosedTools++
    allToolClosed = false
    if (st.data?.name === 'cua') {
      const args = st.data?.arguments ?? {}
      cuaRaw.push({ method: args.method ?? 'unknown', startMs: st.time, endMs: null, content: null, isError: false, fromPtc: true })
    }
  }
  for (const [id, t] of toolCallsById) {
    if (t.endMs === null) { unclosedTools++; allToolClosed = false }
    if (t.name === 'cua') {
      cuaRaw.push({ method: t.args.method ?? 'unknown', startMs: t.startMs, endMs: t.endMs, content: t.content, isError: t.isError, fromPtc: false })
    }
  }
  const cuaCalls = cuaRaw.map(c => ({
    ...c,
    kind: classifyMethod(c.method),
    textBytes: textBytesOfContent(c.content),
    foregroundChanged: detectForeground(c.content),
  }))

  const steps = [...stepsMap.values()].sort((a, b) => (a.turn - b.turn) || (a.step - b.step)).map(s => {
    const allAttempts = [...s.attempts, ...(s.committed ? [s.committed] : [])]
    const committedTimes = s.committed ? streamTimes(s.committed.data?.stream) : []
    const allTimes = allAttempts.flatMap(a => streamTimes(a.data?.stream))
    const firstAll = allTimes.length ? Math.min(...allTimes) : null
    const firstCommitted = committedTimes.length ? Math.min(...committedTimes) : null
    const finishT = s.committed ? streamFinishTime(s.committed.data?.stream) : null
    const blockEnds = s.committed ? (s.committed.data?.stream ?? []).filter(x => x?.type === 'chunk' && x.chunk?.type === 'block-end' && Number.isFinite(x.time)).map(x => x.time) : []
    const completeAt = s.committed ? (finishT ?? (blockEnds.length ? Math.max(...blockEnds) : (Number.isFinite(s.committed.time) ? s.committed.time : null))) : null
    const basis = s.committed ? (finishT !== null ? 'finish-chunk' : blockEnds.length ? 'block-end' : Number.isFinite(s.committed.time) ? 'message-commit' : null) : null
    // 未完成/失败步骤：取已知失败尝试的 finish、最后流块或 attempt 事件时刻，纳入模型耗时与区间，但不伪造完整指令时延。
    const attemptEnds = s.attempts.flatMap(a => {
      const ft = streamFinishTime(a.data?.stream)
      const times = streamTimes(a.data?.stream).filter(Number.isFinite)
      const t = Number.isFinite(ft) ? ft : times.length ? Math.max(...times) : (Number.isFinite(a.time) ? a.time : null)
      return Number.isFinite(t) ? [t] : []
    })
    const knownModelEnd = Number.isFinite(completeAt) ? completeAt : (attemptEnds.length ? Math.max(...attemptEnds) : null)
    const start = s.startMs
    const diff = v => (Number.isFinite(start) && Number.isFinite(v) ? Math.max(0, v - start) : null)
    return {
      turn: s.turn, step: s.step, startMs: start,
      firstResponseMs: diff(firstAll),
      firstCommittedResponseMs: diff(firstCommitted),
      completeInstructionMs: diff(completeAt),
      knownModelMs: diff(knownModelEnd),
      completeAtMs: Number.isFinite(completeAt) ? completeAt : null,
      completeBasis: basis,
      incomplete: !s.committed || !Number.isFinite(completeAt),
      toolCalls: s.toolCallsList.length,
      toolNames: s.toolCallsList.map(c => c.name),
      attemptsCount: s.attempts.length + (s.committed ? 1 : 0),
      modelSpan: Number.isFinite(start) && Number.isFinite(knownModelEnd) ? [start, knownModelEnd] : null,
    }
  })

  let segments = null
  if (Number.isFinite(startMs) && Number.isFinite(endMs)) {
    const clamp = ([s, e]) => [Math.max(startMs, Math.min(endMs, s)), Math.max(startMs, Math.min(endMs, e))]
    const rawM = steps.filter(s => s.modelSpan).map(s => clamp(s.modelSpan))
    const rawA = approvalIntervals.map(clamp)
    const rawT = toolIntervals.map(clamp)
    const m0 = mergeIntervals(rawM), a0 = mergeIntervals(rawA), t0 = mergeIntervals(rawT)
    const overlapMsObserved = sumLen(m0) + sumLen(a0) + sumLen(t0) - sumLen(mergeIntervals([...rawM, ...rawA, ...rawT]))
    const aAlloc = a0
    const mAlloc = subtractIntervals(m0, a0)
    const tAlloc = subtractIntervals(t0, mergeIntervals([...a0, ...mAlloc]))
    const aMs = sumLen(aAlloc), mMs = sumLen(mAlloc), tMs = sumLen(tAlloc)
    const otherMs = Math.max(0, endToEndMs - (aMs + mMs + tMs))
    segments = {
      modelMs: mMs, toolMs: tMs, approvalMs: aMs, otherOrUnattributedMs: otherMs,
      sumMs: aMs + mMs + tMs + otherMs, endToEndMs,
      complete: allToolClosed && unclosedTools === 0 && steps.every(s => !s.incomplete),
      unclosedTools, overlapMsObserved,
      priorityRule: 'approval > model > tool > otherOrUnattributed（各自先取区间并集，再按优先级互斥相减，嵌套不重复相加）',
    }
    if (otherMs !== endToEndMs - (aMs + mMs + tMs)) notes.push('时间戳存在区间超出窗口的异常，otherOrUnattributedMs 已截为 0')
  }

  const cua = summarizeCuaCalls(cuaCalls)
  const dedicated = Number.isSafeInteger(options.dedicatedRequests) && options.dedicatedRequests >= 0 ? options.dedicatedRequests : null
  const mainAttempts = responses + failedAttempts
  const mainAuxRequests = mainAttempts + titleRequests
  return {
    format: 'session-v4',
    sessionId: parsed.header?.id ?? null,
    cwd: parsed.header?.cwd ?? null,
    agentPreset: parsed.header?.agentPreset ?? null,
    timingsAvailable,
    startMs, endMs,
    endToEndMs,
    externalWallMs,
    observedWallMs,
    completedTurn,
    turnReason,
    timedOut,
    segments,
    pageWaitMs: null,
    pageWaitNote: 'DSH rc.4 会话日志无独立页面加载等待事件；页面等待包含在 toolMs 或 otherOrUnattributedMs 内，不伪拆、不用历史 844s/47s 补齐',
    approvals: { asked: approvalsAsked, decided: approvalsDecided },
    models: {
      main: {
        responses, failedAttempts, retries,
        totalAttempts: responses + failedAttempts,
        usage: usageSum, usageComplete: usageComplete && usageReported > 0,
      },
      auxiliary: { titleRequests, compactionStarts },
      mainAuxRequests,
      dedicated,
      dedicatedSource: dedicated !== null ? 'explicit-telemetry' : 'none',
      dedicatedUnknownReason: dedicated === null ? '未提供专用模型路由遥测（receipt.telemetry.dedicatedRequests）时记未知（null），不冒充 0' : undefined,
      totalRequests: dedicated !== null ? mainAuxRequests + dedicated : null,
      totalKnownRequests: mainAuxRequests + (dedicated ?? 0),
      totalRequestsComplete: dedicated !== null,
      observed: observedModels,
      observedEfforts: [...observedEfforts],
      byModel: Object.fromEntries(modelKeys),
    },
    cua,
    steps: steps.map(({ modelSpan, ...rest }) => rest),
    unclosed: { tools: unclosedTools, steps: steps.filter(s => s.incomplete).length, approvals: approvalsOpen.size },
    notes,
  }
}

function analyzeHeadlessJson(parsed) {
  const rows = parsed.events
  const sessionRow = rows.find(r => r.type === 'session')
  const finalRow = rows.filter(r => r.type === 'final').at(-1)
  const turnEndRow = rows.filter(r => r.type === 'status' && r.phase === 'turn_end').at(-1)
  const stepStarts = rows.filter(r => r.type === 'status' && r.phase === 'step_start')
  const calls = new Map()
  const cuaRaw = []
  for (const r of rows) {
    if (r.type === 'tool_call') calls.set(r.callId, { tool: r.tool, input: r.input ?? {}, result: null, status: null, truncated: false })
    if (r.type === 'tool_result') {
      const c = calls.get(r.callId)
      if (c && c.result === null) { c.result = r.result ?? ''; c.status = r.status; c.truncated = r.truncated === true }
    }
  }
  for (const c of calls.values()) {
    if (c.tool === 'cua') {
      const method = c.input?.method ?? 'unknown'
      const isRead = classifyMethod(method) !== 'action' && classifyMethod(method) !== 'other'
      const text = typeof c.result === 'string' ? c.result : ''
      cuaRaw.push({
        method, kind: classifyMethod(method), startMs: null, endMs: null,
        textBytes: isRead && !c.truncated && c.result !== null ? Buffer.byteLength(text, 'utf8') : (isRead ? null : textBytesOfContent([])),
        lowerBoundBytes: isRead ? Buffer.byteLength(text, 'utf8') : 0,
        isError: c.status === 'error', foregroundChanged: c.truncated ? null : (/"foregroundChanged"\s*:\s*true/.test(text)),
      })
    }
  }
  // 修正非读取项的 textBytes 计算：只在 summarizeCuaCalls 中累加读取项
  const cua = summarizeCuaCalls(cuaRaw)
  if (cua.statusReadTextBytes === null) {
    cua.statusReadTextBytesLowerBound = cuaRaw.reduce((s, c) => s + (c.lowerBoundBytes ?? 0), 0)
  }
  let uIn = 0, uOut = 0, uTot = 0, uComplete = true
  for (const r of rows.filter(x => x.type === 'status' && x.phase === 'step_end')) {
    if (r.usage) { uIn += r.usage.inputTokens ?? 0; uOut += r.usage.outputTokens ?? 0; uTot += r.usage.totalTokens ?? 0 }
    else uComplete = false
  }
  if (!rows.some(x => x.type === 'status' && x.phase === 'step_end')) uComplete = false
  const turnReason = turnEndRow?.reason ?? finalRow?.reason ?? null
  return {
    format: 'headless-json',
    sessionId: sessionRow?.sessionId ?? finalRow?.sessionId ?? null,
    cwd: sessionRow?.cwd ?? null,
    agentPreset: null,
    timingsAvailable: false,
    startMs: null, endMs: null, endToEndMs: null, observedWallMs: null,
    completedTurn: turnReason?.kind === 'completed',
    turnReason,
    timedOut: turnReason?.kind === 'timeout',
    segments: null,
    pageWaitMs: null,
    pageWaitNote: 'headless --json 事件不含时间戳；必须结合持久 session.v4.jsonl[.zstd] 才能核对时延与分段',
    approvals: { asked: null, decided: null },
    models: {
      main: { responses: null, failedAttempts: null, retries: null, totalAttempts: null, stepCount: stepStarts.length, usage: { inputTokens: uIn, outputTokens: uOut, totalTokens: uTot }, usageComplete: uComplete },
      auxiliary: { titleRequests: null, compactionStarts: null },
      mainAuxRequests: null, dedicated: null, totalRequests: null, totalKnownRequests: null, totalRequestsComplete: false, observed: [], byModel: {},
    },
    cua,
    steps: stepStarts.map((s, i) => ({ turn: s.turn, step: s.step ?? i + 1, startMs: null, firstResponseMs: null, completeInstructionMs: null, incomplete: null })),
    unclosed: { tools: [...calls.values()].filter(c => c.result === null).length, steps: null, approvals: null },
    notes: ['--json 输出对字符串有 8KB 截断且不含时间戳；截断的状态读取只给字节下界，精确值记 null'],
  }
}

export function extractTiming(source, options = {}) {
  let sessionInput = source, headlessInput = null
  if (source && typeof source === 'object' && !Buffer.isBuffer(source) && !Array.isArray(source) && ('sessionLog' in source || 'headlessJson' in source)) {
    sessionInput = source.sessionLog ?? null
    headlessInput = source.headlessJson ?? null
    options = { ...source, ...options }
  }
  const base = sessionInput !== null ? (() => {
    const parsed = parseSessionLog(sessionInput)
    return parsed.format === 'headless-json' ? analyzeHeadlessJson(parsed) : analyzeSession(parsed, options)
  })() : analyzeHeadlessJson(parseSessionLog(headlessInput))

  if (headlessInput !== null && sessionInput !== null && base.format === 'session-v4') {
    const hj = analyzeHeadlessJson(parseSessionLog(headlessInput))
    const sessionIdMatch = typeof base.sessionId === 'string' && base.sessionId.length > 0 && base.sessionId === hj.sessionId
    const reasonMatch = (base.turnReason?.kind ?? null) !== null && (base.turnReason?.kind ?? null) === (hj.turnReason?.kind ?? null)
    base.crossCheck = { sessionIdMatch, reasonMatch, ok: sessionIdMatch && reasonMatch, sessionJsonSessionId: hj.sessionId, finalReason: hj.turnReason }
    base.sessionMismatch = !sessionIdMatch
  } else base.crossCheck = null
  return base
}