import fs from 'node:fs'
import { pathToFileURL } from 'node:url'

export const METER_SCHEMA_VERSION = 'end-to-end031/v1'

const ROLES = ['main', 'aux', 'stub', 'unknown']
const roleOf = (v) => (ROLES.includes(v) ? v : 'unknown')

export function quantile(values, q, method = 'linear-type7') {
  if (method !== 'linear-type7') throw new Error('unsupported quantile method: ' + method)
  if (!Array.isArray(values)) throw new Error('values must be array')
  if (!(q >= 0 && q <= 1)) throw new Error('q must be in [0,1]')
  const v = values.filter((x) => Number.isFinite(x)).slice().sort((a, b) => a - b)
  if (v.length === 0) return null
  const h = (v.length - 1) * q
  const lo = Math.floor(h)
  const hi = Math.ceil(h)
  return v[lo] + (h - lo) * (v[hi] - v[lo])
}

function normPoint(p) {
  const s = Array.isArray(p) ? p[0] : p?.start
  const e = Array.isArray(p) ? p[1] : p?.end
  if (!Number.isFinite(s)) throw new Error('interval start must be finite')
  if (e === undefined || e === null) return { start: s, end: null }
  if (!Number.isFinite(e) || e < s) throw new Error('negative interval or non-finite end')
  return { start: s, end: e }
}

export function unionIntervals(points) {
  if (!Array.isArray(points)) throw new Error('intervals must be array')
  const norm = points.map(normPoint)
  const closed = norm.filter((p) => p.end !== null).sort((a, b) => a.start - b.start || a.end - b.end)
  let merged = 0, mergedCount = 0
  let curS = null, curE = null
  const mergeOne = () => { if (curS !== null) { merged += curE - curS; mergedCount++ } }
  for (const p of closed) {
    if (curS === null) { curS = p.start; curE = p.end; continue }
    if (p.start <= curE) { if (p.end > curE) curE = p.end }
    else { mergeOne(); curS = p.start; curE = p.end }
  }
  mergeOne()
  const openIntervals = norm.length - closed.length
  return {
    ms: openIntervals === 0 ? merged : null,
    closedLowerBoundMs: merged,
    openIntervals,
    closedIntervals: mergedCount,
    complete: openIntervals === 0,
  }
}

function stableString(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map(stableString).join(',') + ']'
  return '{' + Object.keys(value).sort().map((k) => JSON.stringify(k) + ':' + stableString(value[k])).join(',') + '}'
}

function basisPriority(e) {
  if (e.basis === 'session-event') return 1
  if (e.basis === 'driver') return 2
  return 3
}

function finalizeUnion(points, penaltyCount = 0, extra = {}) {
  const u = unionIntervals(points)
  const closedList = points.map(normPoint).filter((p) => p.end !== null).sort((a, b) => a.start - b.start)
  let mergedCount = 0, curS = null, curE = null
  for (const p of closedList) {
    if (curS === null) { curS = p.start; curE = p.end; continue }
    if (p.start <= curE) { if (p.end > curE) curE = p.end }
    else { mergedCount++; curS = p.start; curE = p.end }
  }
  if (curS !== null) mergedCount++
  const bad = penaltyCount > 0
  return {
    ms: bad ? null : u.ms,
    closedLowerBoundMs: u.closedLowerBoundMs,
    openIntervals: u.openIntervals + penaltyCount,
    closedIntervals: mergedCount,
    complete: !bad && u.complete,
    ...extra,
  }
}

function pairIntervals(events, startKind, endKind, keyOf, issues = null) {
  const groups = new Map()
  const groupKeys = new Map()
  const getGroup = (k) => {
    if (!groupKeys.has(k)) groupKeys.set(k, k)
    if (!groups.has(k)) groups.set(k, { starts: [], ends: [] })
    return groups.get(k)
  }
  for (const e of events) {
    if (e.kind === startKind) getGroup(keyOf(e)).starts.push(e)
    else if (e.kind === endKind) getGroup(keyOf(e)).ends.push(e)
  }
  const intervals = []
  let openCount = 0, unmatchedEnds = 0, negativePairs = 0, duplicateStarts = 0
  let startCount = 0, endCount = 0
  const endDetails = []
  for (const [gk, g] of groups.entries()) {
    startCount += g.starts.length
    endCount += g.ends.length
    duplicateStarts += Math.max(0, g.starts.length - 1)
    const sortedS = g.starts.slice().sort((a, b) => basisPriority(b) - basisPriority(a) || a.at - b.at || a.seq - b.seq)
    const s = sortedS[0]
    const sortedE = g.ends.slice().sort((a, b) => basisPriority(b) - basisPriority(a) || a.at - b.at || a.seq - b.seq)
    const e = sortedE[0]
    if (s && e) {
      if (e.at < s.at) {
        negativePairs++
        if (issues) issues.push({ code: 'negative-interval', kind: startKind, key: String(gk), startAt: s.at, endAt: e.at })
      } else {
        intervals.push({ start: s.at, end: e.at })
        endDetails.push({ start: s, end: e })
      }
    } else if (s && !e) {
      openCount++
    } else if (!s && e) {
      unmatchedEnds++
    }
  }
  return {
    intervals, openCount, unmatchedEnds, negativePairs, duplicateStarts, startCount, endCount,
    groupCount: groups.size, endDetails,
  }
}

function diffMs(a, b, issues, label) {
  if (a === null || a === undefined || b === null || b === undefined) return null
  const d = b - a
  if (d < 0) {
    issues.push({ code: 'negative-latency', label })
    return null
  }
  return d
}

export function replayMeter(recording) {
  if (!recording || typeof recording !== 'object') throw new Error('recording required')
  for (const k of ['clockId', 'batchId', 'version', 'taskId']) {
    if (typeof recording[k] !== 'string' || !recording[k].trim()) throw new Error('missing ' + k)
  }
  if (!Array.isArray(recording.events)) throw new Error('recording.events must be array')

  const issues = []
  let duplicatesIgnored = Number.isSafeInteger(recording.duplicatesIgnored) && recording.duplicatesIgnored >= 0
    ? recording.duplicatesIgnored
    : 0
  const rawNorm = []
  eventLoop: for (let i = 0; i < recording.events.length; i++) {
    const e = recording.events[i]
    if (!e || typeof e !== 'object') { issues.push({ code: 'invalid-event', index: i }); continue }
    if (!Number.isFinite(e.at) || e.at < 0) { issues.push({ code: 'invalid-time', eventId: e.eventId ?? null }); continue }
    if (e.clockId !== undefined && e.clockId !== recording.clockId) { issues.push({ code: 'cross-clock-event', eventId: e.eventId ?? null }); continue }
    for (const k of ['batchId', 'version', 'taskId']) {
      if (e[k] !== undefined && e[k] !== recording[k]) {
        issues.push({ code: 'cross-identity-event', field: k, eventId: e.eventId ?? null })
        continue eventLoop
      }
    }
    const seq = Number.isFinite(e.seq) ? e.seq : i
    const eventId = typeof e.eventId === 'string' && e.eventId ? e.eventId : 'auto-' + i
    const { eventId: _id, seq: _seq, clockId: _cid, batchId: _bid, version: _ver, taskId: _tid, ...rest } = e
    const clean = { eventId, seq, at: e.at, kind: String(e.kind), ...rest }
    rawNorm.push({ event: clean, sortKey: e.at + '|' + String(seq).padStart(20, '0') + '|' + eventId + '|' + stableString(clean) })
  }
  rawNorm.sort((a, b) => (a.event.at - b.event.at) || (a.event.seq - b.event.seq) || a.sortKey.localeCompare(b.sortKey))
  const seenIds = new Map()
  const events = []
  for (const { event } of rawNorm) {
    if (seenIds.has(event.eventId)) {
      if (seenIds.get(event.eventId) === stableString(event)) {
        duplicatesIgnored++
      } else {
        issues.push({ code: 'event-id-conflict', eventId: event.eventId })
      }
      continue
    }
    seenIds.set(event.eventId, stableString(event))
    events.push(event)
  }
  // Any cross-identity event also invalidates clean comparability via validation.ok=false.

  const firstOf = (kind) => events.find((e) => e.kind === kind)
  const lastOf = (kind) => { for (let i = events.length - 1; i >= 0; i--) if (events[i].kind === kind) return events[i]; return undefined }

  const userStart = firstOf('user-initiated')
  const driverStart = firstOf('driver-start')
  const accepted = firstOf('task-accepted')
  const userInitiatedAt = userStart ? userStart.at : null
  const driverStartAt = driverStart ? driverStart.at : null
  const acceptedAt = accepted ? accepted.at : null
  const t0Basis = userInitiatedAt !== null ? 'user-initiated' : driverStartAt !== null ? 'driver-start' : null

  const notifications = events.filter((e) => e.kind === 'notification')
  const driverNote = notifications.find((e) => e.basis === 'driver-received') || null
  const noteForNotification = driverNote || notifications[0] || null
  const indepNote = notifications.find((e) => e.basis === 'independent-oracle')
    || notifications.find((e) => e.basis === 'target-observed') || null
  const notificationAt = noteForNotification ? noteForNotification.at : null
  const notificationBasis = noteForNotification ? (noteForNotification.basis || 'driver-received') : null
  const independentReceiptAt = indepNote ? indepNote.at : null

  const finalAnswer = firstOf('final-answer')
  const finalAnswerAt = finalAnswer ? finalAnswer.at : null
  const verdict = lastOf('oracle-verdict')
  const verified = verdict && typeof verdict.verified === 'boolean' ? verdict.verified : null

  const timeoutEvent = firstOf('timeout')
  const cancelEvent = firstOf('cancelled')
  const deniedEvent = firstOf('denied')
  const runEnd = lastOf('run-end')
  let outcome = 'unknown'
  if (verified === true && !timeoutEvent && !cancelEvent && !deniedEvent) outcome = 'verified'
  else if (timeoutEvent) outcome = 'timeout'
  else if (cancelEvent) outcome = 'cancelled'
  else if (deniedEvent) outcome = 'denied'
  else if (verified === false) outcome = 'failed'
  else if (runEnd && ['failed', 'cancelled', 'timeout'].includes(runEnd.outcome)) outcome = runEnd.outcome

  // Logical model attempts by requestId
  const attemptMap = new Map()
  for (const e of events) {
    if (e.kind !== 'model-attempt-start' && e.kind !== 'model-attempt-end') continue
    const rid = e.requestId
    if (typeof rid !== 'string' || !rid) {
      issues.push({ code: 'missing-request-id', kind: e.kind })
      continue
    }
    if (!attemptMap.has(rid)) attemptMap.set(rid, { requestId: rid, starts: [], ends: [] })
    if (e.kind === 'model-attempt-start') attemptMap.get(rid).starts.push(e)
    else attemptMap.get(rid).ends.push(e)
  }
  const attempts = []
  for (const a of attemptMap.values()) {
    a.starts.sort((x, y) => x.at - y.at || x.seq - y.seq)
    a.ends.sort((x, y) => x.at - y.at || x.seq - y.seq)
    const s = a.starts[0], e = a.ends[0]
    if (!s || a.starts.length !== 1 || a.ends.length > 1 || (e && e.at < s.at)) {
      issues.push({ code: 'invalid-model-interval', requestId: a.requestId })
    }
    const role = roleOf(s?.role ?? e?.role)
    const chunkCount = Number.isFinite(e?.chunkCount) && e.chunkCount >= 0 ? e.chunkCount : 0
    attempts.push({
      requestId: a.requestId, role, start: s || null, end: e || null,
      open: Boolean(s && !e), unmatchedEnd: Boolean(!s && e),
      outcome: e ? String(e.outcome || 'unknown') : 'open',
      chunkCount, finishReasonKind: typeof e?.finishReasonKind === 'string' ? e.finishReasonKind : null,
    })
  }
  attempts.sort((a, b) => (a.start?.at ?? a.end?.at) - (b.start?.at ?? b.end?.at) || a.requestId.localeCompare(b.requestId))

  const logicalByRole = {}
  for (const r of ROLES) logicalByRole[r] = { logicalRequests: 0, completed: 0, failed: 0, cancelled: 0, open: 0 }
  const logicalIntervalsAll = []
  const logicalIntervalsByRole = { main: [], aux: [], stub: [], unknown: [] }
  const logicalMissingIntervals = { main: 0, aux: 0, stub: 0, unknown: 0 }
  let logicalOpen = 0, logicalCompleted = 0, logicalFailed = 0, logicalCancelled = 0, logicalAbandoned = 0, chunksTotal = 0
  const finishReasons = {}
  let logicalPenaltyAll = 0
  for (const a of attempts) {
    if (a.start) {
      logicalByRole[a.role].logicalRequests++
      if (a.end && a.end.at >= a.start.at) {
        logicalIntervalsAll.push({ start: a.start.at, end: a.end.at })
        logicalIntervalsByRole[a.role].push({ start: a.start.at, end: a.end.at })
      } else {
        logicalMissingIntervals[a.role]++
        logicalPenaltyAll++
      }
    } else {
      logicalMissingIntervals[a.role]++
      logicalPenaltyAll++
    }
    if (a.open) logicalOpen++
    chunksTotal += a.chunkCount
    if (a.finishReasonKind) finishReasons[a.finishReasonKind] = (finishReasons[a.finishReasonKind] || 0) + 1
    if (a.outcome === 'completed') { logicalCompleted++; logicalByRole[a.role].completed++ }
    else if (a.outcome === 'failed') { logicalFailed++; logicalByRole[a.role].failed++ }
    else if (a.outcome === 'cancelled') { logicalCancelled++; logicalByRole[a.role].cancelled++ }
    else if (a.end) logicalAbandoned++
  }
  logicalByRole.main.open = attempts.filter(a => a.role === 'main' && a.open).length
  logicalByRole.aux.open = attempts.filter(a => a.role === 'aux' && a.open).length
  logicalByRole.stub.open = attempts.filter(a => a.role === 'stub' && a.open).length
  logicalByRole.unknown.open = attempts.filter(a => a.role === 'unknown' && a.open).length

  // HTTP transport pairing by transportId
  const httpMap = new Map()
  for (const e of events) {
    if (e.kind !== 'http-start' && e.kind !== 'http-end') continue
    const tid = e.transportId
    if (typeof tid !== 'string' || !tid) { issues.push({ code: 'missing-transport-id', kind: e.kind }); continue }
    if (!httpMap.has(tid)) httpMap.set(tid, { starts: [], ends: [] })
    if (e.kind === 'http-start') httpMap.get(tid).starts.push(e)
    else httpMap.get(tid).ends.push(e)
  }
  const httpStartsByRequest = new Map()
  const httpIntervalsAll = []
  const httpAttemptsRole = { main: 0, aux: 0, stub: 0, unknown: 0 }
  const httpCompleteRole = { main: 0, aux: 0, stub: 0, unknown: 0 }
  let httpOpen = 0, httpUnmatchedEnd = 0, httpRejectedOrIncomplete = 0, httpErrorResponses = 0, httpPenaltyAll = 0
  const attemptRoleById = new Map(attempts.map((a) => [a.requestId, a.role]))
  let invalidTransport = false
  for (const g of httpMap.values()) {
    g.starts.sort((a, b) => a.at - b.at || a.seq - b.seq)
    g.ends.sort((a, b) => a.at - b.at || a.seq - b.seq)
    const s = g.starts[0], e = g.ends[0]
    const rid = s?.requestId ?? e?.requestId
    const role = roleOf(s?.role ?? (rid && attemptRoleById.has(rid) ? attemptRoleById.get(rid) : e?.role))
    const invalid = !s || g.starts.length !== 1 || g.ends.length > 1 || (e && e.at < s.at) ||
      (e?.requestId && e.requestId !== s?.requestId) || (e?.role && e.role !== role) ||
      (rid && attemptRoleById.get(rid) !== role)
    if (invalid) invalidTransport = true
    if (s) {
      httpAttemptsRole[role]++
      if (rid) httpStartsByRequest.set(rid, (httpStartsByRequest.get(rid) || 0) + 1)
      if (e && e.at >= s.at) httpIntervalsAll.push({ start: s.at, end: e.at })
      else httpPenaltyAll++
    }
    if (!s && e) httpUnmatchedEnd++
    if (s && !e) httpOpen++
    if (e) {
      const complete = !invalid && e.responseComplete === true
      if (complete) httpCompleteRole[role]++
      else httpRejectedOrIncomplete++
      if (Number.isFinite(e.httpStatus) && e.httpStatus >= 400) httpErrorResponses++
    }
  }

  // Physical sends (trusted hook only, never http-start)
  const physicalRole = { main: 0, aux: 0, stub: 0, unknown: 0 }
  const physicalByRequest = new Map()
  const sends = new Set()
  let physicalTotal = 0, physicalUnlinkedRequest = 0
  for (const e of events) {
    if (e.kind !== 'physical-send') continue
    physicalTotal++
    const rid = typeof e.requestId === 'string' && e.requestId ? e.requestId : null
    const role = roleOf(e.role ?? (rid && attemptRoleById.has(rid) ? attemptRoleById.get(rid) : undefined))
    if (!e.transportId || sends.has(e.transportId) || !rid || attemptRoleById.get(rid) !== role) {
      physicalUnlinkedRequest++
      continue
    }
    sends.add(e.transportId)
    physicalRole[role]++
    physicalByRequest.set(rid, (physicalByRequest.get(rid) || 0) + 1)
  }

  const modelBoundary = recording.modelBoundary || 'metered'
  const totalHttpAttempts = Object.values(httpAttemptsRole).reduce((a, b) => a + b, 0)
  const zeroModelClean = modelBoundary === 'observed-zero' && attempts.length === 0 && httpMap.size === 0 && physicalTotal === 0
  const boundaryViolated = modelBoundary === 'observed-zero' && !zeroModelClean
  const zeroModelBasis = zeroModelClean ? 'caller-declared-boundary' : null
  const nonStubLogicalCount = attempts.filter((a) => a.role !== 'stub').length

  const transportTapAttached = recording.transportTapAttached === true
  const physicalTapAttached = recording.physicalTapAttached === true
  const nonStubAttempts = attempts.filter((a) => a.role !== 'stub')
  let transportCoverage
  if (!transportTapAttached) transportCoverage = 'not-attached'
  else if (invalidTransport || httpOpen > 0) transportCoverage = 'incomplete'
  else if (httpAttemptsRole.unknown > 0) transportCoverage = 'unattributed-present'
  else if (nonStubAttempts.some((a) => !httpStartsByRequest.get(a.requestId))) transportCoverage = 'incomplete'
  else if (totalHttpAttempts === 0 && nonStubLogicalCount > 0 && !zeroModelClean) transportCoverage = 'unverified-zero'
  else transportCoverage = 'correlated'

  let physicalCoverage
  if (!physicalTapAttached) physicalCoverage = 'hook-not-attached'
  else if (physicalRole.unknown > 0 || physicalUnlinkedRequest > 0) physicalCoverage = 'unattributed-present'
  else if (nonStubAttempts.some((a) => !physicalByRequest.get(a.requestId))) physicalCoverage = 'incomplete'
  else if (physicalTotal === 0 && nonStubLogicalCount > 0 && !zeroModelClean) physicalCoverage = 'unverified-zero'
  else physicalCoverage = 'correlated'

  const modelByRole = {}
  for (const r of ROLES) {
    const roleComplete = zeroModelClean ? 0 : boundaryViolated ? null : transportCoverage === 'correlated' ? httpCompleteRole[r] : null
    const rolePhysical = zeroModelClean ? 0 : boundaryViolated ? null : physicalCoverage === 'correlated' ? physicalRole[r] : null
    modelByRole[r] = {
      logicalRequests: logicalByRole[r].logicalRequests,
      httpAttempts: zeroModelClean ? 0 : httpAttemptsRole[r],
      physicalSends: rolePhysical,
      completeResponses: roleComplete,
      observedPhysicalSends: physicalRole[r],
      observedCompleteResponses: httpCompleteRole[r],
    }
  }
  let observedExtraPhysicalSends = 0
  for (const n of physicalByRequest.values()) if (n > 1) observedExtraPhysicalSends += n - 1

  // Tools, programs, actions, bindings, cleanup, process release
  const toolP = pairIntervals(events, 'tool-start', 'tool-end', (e) => e.toolCallId, issues)
  const toolUnion = finalizeUnion(toolP.intervals, toolP.openCount + toolP.unmatchedEnds + toolP.negativePairs)
  const toolsError = events.filter((e) => e.kind === 'tool-end' && e.isError === true).length
  const toolsUnlinked = events.filter((e) => e.kind === 'tool-start' && !e.requestId).length

  const progP = pairIntervals(events, 'program-start', 'program-end', (e) => e.programId, issues)
  const progUnion = finalizeUnion(progP.intervals, progP.openCount + progP.unmatchedEnds + progP.negativePairs)

  const actP = pairIntervals(events, 'action-start', 'action-end', (e) => e.actionId, issues)
  const pointActions = events.filter((e) => e.kind === 'action')
  const pointIntervals = []
  let pointUnknownDuration = 0
  const byType = {}
  for (const a of pointActions) {
    const t = typeof a.actionType === 'string' && a.actionType ? a.actionType : 'other'
    byType[t] = (byType[t] || 0) + 1
    if (Number.isFinite(a.durationMs) && a.durationMs >= 0) pointIntervals.push({ start: a.at - a.durationMs, end: a.at })
    else pointUnknownDuration++
  }
  for (const a of events.filter((e) => e.kind === 'action-start')) {
    const t = typeof a.actionType === 'string' && a.actionType ? a.actionType : 'other'
    if (!events.some((e) => e.kind === 'action-end' && e.actionId === a.actionId)) byType[t] = byType[t] || 0
  }
  const actIntervals = actP.intervals.concat(pointIntervals)
  const actPenalty = actP.openCount + actP.unmatchedEnds + actP.negativePairs + pointUnknownDuration
  const actionUnion = finalizeUnion(actIntervals, actPenalty)
  for (const p of actP.endDetails) {
    const t = typeof p.end.actionType === 'string' ? p.end.actionType : typeof p.start.actionType === 'string' ? p.start.actionType : 'other'
    byType[t] = (byType[t] || 0) + 1
  }
  const sortedByType = Object.fromEntries(Object.keys(byType).sort().map((k) => [k, byType[k]]))

  const bindP = pairIntervals(events, 'binding-start', 'binding-end', (e) => e.bindingId || 'default', issues)
  const bindUnion = finalizeUnion(bindP.intervals, bindP.openCount + bindP.unmatchedEnds + bindP.negativePairs)

  const cleanP = pairIntervals(events, 'cleanup-start', 'cleanup-end', (e) => e.cleanupId || e.stage || 'default', issues)
  const cleanupUnion = finalizeUnion(cleanP.intervals, cleanP.openCount + cleanP.unmatchedEnds + cleanP.negativePairs)
  const cleanupEnds = events.filter((e) => e.kind === 'cleanup-end')
  const cleanupEndMax = cleanupEnds.length ? Math.max(...cleanupEnds.map((e) => e.at)) : null
  const cleanupComplete = cleanupEnds.some((e) => e.ok === false)
    ? false
    : cleanP.groupCount > 0 && cleanupUnion.complete ? true : null

  const procP = pairIntervals(events, 'process-release-start', 'process-released', (e) => e.processRef || 'default', issues)
  const procUnion = finalizeUnion(procP.intervals, procP.openCount + procP.unmatchedEnds + procP.negativePairs)
  const procReleasedEvents = events.filter((e) => e.kind === 'process-released')
  const lastProcessReleasedAt = procReleasedEvents.length ? Math.max(...procReleasedEvents.map((e) => e.at)) : null
  const tailAfterAnswerBase = Math.max(cleanupEndMax ?? -Infinity, lastProcessReleasedAt ?? -Infinity)
  const endAfterAnswerMs = finalAnswerAt !== null && Number.isFinite(tailAfterAnswerBase)
    ? Math.max(0, tailAfterAnswerBase - finalAnswerAt) : null
  const firstCleanupStart = firstOf('cleanup-start')
  const releaseTailFromCleanupStartMs = firstCleanupStart && lastProcessReleasedAt !== null
    ? Math.max(0, lastProcessReleasedAt - firstCleanupStart.at) : null

  const handoffCount = events.filter((e) => e.kind === 'handoff').length
  const mainAttempts = attempts.filter((a) => a.role === 'main').length
  const auxAttempts = attempts.filter((a) => a.role === 'aux').length

  const logicalAllUnion = finalizeUnion(logicalIntervalsAll, attempts.filter((a) => !(a.start && a.end && a.end.at >= a.start.at)).length)

  const intervalUnion = {
    modelAll: logicalAllUnion,
    byRole: {
      main: finalizeUnion(logicalIntervalsByRole.main, logicalMissingIntervals.main),
      aux: finalizeUnion(logicalIntervalsByRole.aux, logicalMissingIntervals.aux),
      stub: finalizeUnion(logicalIntervalsByRole.stub, logicalMissingIntervals.stub),
      unknown: finalizeUnion(logicalIntervalsByRole.unknown, logicalMissingIntervals.unknown),
    },
    httpRoundTrip: finalizeUnion(httpIntervalsAll, httpPenaltyAll + httpUnmatchedEnd),
  }

  if (boundaryViolated) issues.push({ code: 'unexpected-model-activity' })
  const validationIssues = issues.slice().sort((a, b) => stableString(a).localeCompare(stableString(b)))
  const summary = {
    schemaVersion: recording.schemaVersion || METER_SCHEMA_VERSION,
    clockId: recording.clockId,
    batchId: recording.batchId,
    version: recording.version,
    taskId: recording.taskId,
    executionClass: recording.executionClass || 'real-model',
    modelBoundary,
    zeroModelBasis,
    boundaryViolated,
    meta: recording.meta && typeof recording.meta === 'object' ? { ...recording.meta } : {},
    verified: validationIssues.length || outcome !== 'verified' ? (verified === true ? null : verified) : true,
    outcome: validationIssues.length && outcome === 'verified' ? 'unknown' : outcome,
    t0Basis,
    userInitiatedAt,
    driverStartAt,
    taskAcceptedAt: acceptedAt,
    startAt: userInitiatedAt !== null ? userInitiatedAt : driverStartAt,
    finalAnswerAt,
    notificationAt,
    notificationBasis,
    independentReceiptAt,
    receiptBasis: indepNote ? indepNote.basis : 'missing',
    userToNotificationMs: userInitiatedAt !== null && noteForNotification ? diffMs(userInitiatedAt, notificationAt, issues, 'user-to-notification') : null,
    userToReceiptMs: userInitiatedAt !== null && indepNote ? diffMs(userInitiatedAt, independentReceiptAt, issues, 'user-to-receipt') : null,
    userToIndependentReceiptMs: userInitiatedAt !== null && indepNote ? diffMs(userInitiatedAt, independentReceiptAt, issues, 'user-to-receipt') : null,
    userToFinalAnswerMs: userInitiatedAt !== null && finalAnswerAt !== null ? diffMs(userInitiatedAt, finalAnswerAt, issues, 'user-to-answer') : null,
    driverToNotificationMs: driverStartAt !== null && noteForNotification ? diffMs(driverStartAt, notificationAt, issues, 'driver-to-notification') : null,
    driverToIndependentReceiptMs: driverStartAt !== null && indepNote ? diffMs(driverStartAt, independentReceiptAt, issues, 'driver-to-receipt') : null,
    driverToFinalAnswerMs: driverStartAt !== null && finalAnswerAt !== null ? diffMs(driverStartAt, finalAnswerAt, issues, 'driver-to-answer') : null,
    acceptedToFinalAnswerMs: acceptedAt !== null && finalAnswerAt !== null ? diffMs(acceptedAt, finalAnswerAt, issues, 'accepted-to-answer') : null,
    modelBusyUnionMs: logicalAllUnion.ms,
    toolUnionMs: toolUnion.ms,
    httpRoundTripUnionMs: intervalUnion.httpRoundTrip.ms,
    atomicActionUnionMs: actionUnion.ms,
    cleanupMs: cleanupUnion.ms,
    processReleaseMs: procUnion.ms,
    bindingMs: bindUnion.ms,
    programUnionMs: progUnion.ms,
    mainActualSends: modelByRole.main.physicalSends,
    mainPhysicalSends: modelByRole.main.physicalSends,
    mainCompleteResponses: modelByRole.main.completeResponses,
    auxActualSends: modelByRole.aux.physicalSends,
    auxPhysicalSends: modelByRole.aux.physicalSends,
    auxCompleteResponses: modelByRole.aux.completeResponses,
    mainLogicalRequests: modelByRole.main.logicalRequests,
    auxLogicalRequests: modelByRole.aux.logicalRequests,
    retriesScheduled: events.filter((e) => e.kind === 'retry-scheduled').length,
    retriesStarted: events.filter((e) => e.kind === 'retry-started').length,
    model: {
      logical: {
        total: attempts.length, main: mainAttempts, aux: auxAttempts,
        stub: attempts.filter((a) => a.role === 'stub').length,
        unknown: attempts.filter((a) => a.role === 'unknown').length,
        completed: logicalCompleted, failed: logicalFailed, cancelled: logicalCancelled,
        abandonedOrIncomplete: logicalAbandoned, open: logicalOpen, chunksTotal, finishReasons,
      },
      transportTapAttached,
      transportCoverage,
      http: {
        attempts: totalHttpAttempts, openAttempts: httpOpen,
        observedCompleteResponses: Object.values(httpCompleteRole).reduce((a, b) => a + b, 0),
        httpErrorResponses, rejectedOrIncompleteResponses: httpRejectedOrIncomplete,
        unmatchedEnds: httpUnmatchedEnd,
      },
      physicalTapAttached,
      physicalCoverage,
      physical: { observedSends: physicalTotal, observedExtraPhysicalSends, unlinkedRequestSends: physicalUnlinkedRequest },
      retries: {
        scheduled: events.filter((e) => e.kind === 'retry-scheduled').length,
        started: events.filter((e) => e.kind === 'retry-started').length,
      },
      intervalUnion: { modelAll: logicalAllUnion, byRole: intervalUnion.byRole, httpRoundTrip: intervalUnion.httpRoundTrip },
      byRole: modelByRole,
    },
    tools: {
      started: events.filter((e) => e.kind === 'tool-start').length,
      ended: events.filter((e) => e.kind === 'tool-end').length,
      distinctStarted: toolP.startCount,
      isError: toolsError,
      unlinkedToModel: toolsUnlinked,
      openPairs: toolP.openCount,
      unmatchedEnds: toolP.unmatchedEnds,
    },
    internalPrograms: { started: progP.startCount, ended: progP.endCount },
    atomicActions: { count: pointActions.length + actP.groupCount, byType: sortedByType },
    handoffCount,
    binding: { count: bindP.groupCount },
    cleanup: { started: cleanP.startCount, ended: cleanP.endCount, complete: cleanupComplete, endAfterAnswerMs, releaseTailFromCleanupStartMs },
    processes: { releaseStarted: procP.startCount, released: procP.endCount, openRelease: procP.openCount },
    cancelled: Boolean(cancelEvent),
    timeout: Boolean(timeoutEvent),
    denied: Boolean(deniedEvent),
    duplicatesIgnored,
    validation: { ok: validationIssues.length === 0, issues: validationIssues },
  }
  if (!summary.validation.ok) {
    summary.mainActualSends = summary.mainCompleteResponses = null
    for (const role of Object.values(modelByRole)) role.physicalSends = role.completeResponses = null
  }
  return summary
}

const isCli = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
if (isCli) {
  const file = process.argv[2]
  if (!file) {
    console.error('usage: node replay.mjs <recording.json>')
    process.exit(2)
  }
  const data = JSON.parse(fs.readFileSync(file, 'utf8'))
  process.stdout.write(JSON.stringify(replayMeter(data), null, 2) + '\n')
}
