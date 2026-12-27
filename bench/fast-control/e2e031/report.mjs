import assert from 'node:assert/strict'
import { readHost } from './host.mjs'
import { isReceiptEvent, judgeReceipt } from './receipt.mjs'

const hostKinds = new Set(['accepted', 'answer', 'handoff', 'chunk',
  'request.start', 'request.end', 'tool.start', 'tool.end'])

function uniqueId(ids, id) {
  assert.ok(typeof id === 'string' && id.trim() && !ids.has(id), 'missing or duplicate identity')
  ids.add(id)
}

function unionMs(spans) {
  let total = 0, cursor = 0
  for (const { start, end } of spans.toSorted((a, b) => a.start - b.start)) {
    total += Math.max(0, end - Math.max(start, cursor))
    cursor = Math.max(cursor, end)
  }
  return total
}

function bytes(rows, key) {
  if (rows.some(row => !Number.isSafeInteger(row[key]) || row[key] < 0)) return null
  return rows.reduce((total, row) => total + row[key], 0)
}

function validateEvents({ batchId, version }, { taskId, mode, events }) {
  assert.ok(['fixture', 'execution'].includes(mode) && Array.isArray(events) && events.length)
  const first = events[0]
  assert.ok(first.taskId === taskId && first.batchId === batchId && first.version === version, 'foreign event')
  const host = readHost(events)
  const opened = new Set(), closed = new Set(), finished = new Set(), handedBack = new Set()
  for (const event of events) {
    assert.ok(hostKinds.has(event.kind) || isReceiptEvent(event.kind), 'unknown event')
    if (event.kind === 'tool.start') opened.add(event.toolId)
    if (event.kind === 'tool.end') closed.add(event.toolId)
    if (event.kind === 'request.end') finished.add(event.requestId)
    if (event.kind === 'handoff') {
      assert.ok(opened.has(event.toolId) && host.tools.some(t => t.toolId === event.toolId && t.end === event.at), 'unbound handoff')
      uniqueId(handedBack, event.toolId)
      closed.add(event.toolId)
    }
    if (event.kind === 'answer') {
      assert.ok(finished.has(event.requestId) && host.requests.some(r => r.phase === 'report' && r.requestId === event.requestId), 'unbound answer')
    }
    if (isReceiptEvent(event.kind)) assert.ok(opened.has(event.toolId) && !closed.has(event.toolId), 'unbound operation')
  }
  if (mode === 'execution') assert.ok(host.requests.every(row => row.source === 'stub'))
  return host
}

// A request is not a tool. Dispatch needs a completed planning reply and a
// handoff needs an actual new planning reply, not just the next tool call.
function linkedConversation(events, main, tools) {
  if (events[0].kind !== 'accepted' || events.at(-1).kind !== 'answer') return false
  if (main[0]?.phase !== 'plan' || main.at(-1)?.phase !== 'report' || !tools.length) return false
  const pending = new Set()
  let plan, handoff, report
  for (const e of events) {
    if (e.kind === 'accepted' && e !== events[0]) return false
    if (e.kind === 'answer' && e !== events.at(-1)) return false
    if (e.kind === 'request.start') {
      if (report) return false
      if (e.role === 'main') {
        if (pending.size || e.source !== 'fixture') return false
        if (e.phase === 'plan' && plan) return false
        if (e.phase === 'replan' && !handoff) return false
        if (e.phase === 'report') {
          if (handoff || !plan) return false
          report = e.requestId
        } else {
          plan = e.requestId
          handoff = undefined
        }
      }
    } else if (e.kind === 'tool.start') {
      if (!plan || e.requestId !== plan || report || handoff) return false
      pending.add(e.toolId)
    } else if (e.kind === 'tool.end') {
      pending.delete(e.toolId)
    } else if (e.kind === 'handoff') {
      if (handoff || report || !tools.some(t => t.toolId === e.toolId && t.requestId === plan)) return false
      handoff = e.toolId
    }
  }
  return !!report && events.at(-1).requestId === report && !handoff
}

function analyzeRun(batch, run) {
  const { events, taskId, mode } = run
  const { requests, tools } = validateEvents(batch, run)
  const main = requests.filter(r => r.role === 'main' && r.source === 'fixture')
  const aux = requests.filter(r => r.role === 'aux' && r.source === 'fixture')
  const stubs = requests.filter(r => r.source === 'stub')
  const spans = [...requests, ...tools]
  const busyMs = unionMs(spans)
  const observations = events.filter(e => e.kind === 'observe')
  const actions = events.filter(e => e.kind === 'write' || e.kind === 'confirm')
  const receipt = judgeReceipt(run)
  const start = mode === 'fixture' && events[0].kind === 'accepted' ? events[0].at : null
  const linked = start !== null && linkedConversation(events, main, tools)
  const complete = receipt.verified && linked
  // A failure report still reaches the user. Do not promote it to a success.
  const answer = events.at(-1)
  const answerMs = start !== null && answer.kind === 'answer' && main.some(r => r.requestId === answer.requestId)
    ? answer.at - start : null
  const missingMain = mode === 'fixture' && !main.length
  const missingRequests = missingMain && !requests.length
  const phaseMs = phase => {
    const rows = main.filter(request => request.phase === phase)
    return rows.length ? unionMs(rows) : null
  }
  return {
    taskId, mode, verified: receipt.verified, reason: receipt.reason, complete,
    receiptMs: receipt.verified && start !== null ? receipt.receiptAt - start : null, answerMs,
    counts: { main: missingMain ? null : main.length, aux: missingRequests ? null : aux.length, stub: stubs.length, tools: tools.length,
      handoffs: events.filter(e => e.kind === 'handoff').length, replans: main.filter(r => r.phase === 'replan').length,
      actions: actions.length, observations: observations.length },
    durations: { mainMs: missingMain ? null : unionMs(main), auxMs: missingRequests ? null : unionMs(aux),
      planningMs: phaseMs('plan'), replanningMs: phaseMs('replan'), reportingMs: phaseMs('report'),
      toolMs: unionMs(tools), busyMs,
      executionMs: tools.length ? Math.max(...tools.map(t => t.end)) - Math.min(...tools.map(t => t.start)) : null,
      unattributedMs: linked ? Math.max(0, answerMs - busyMs) : null },
    bytes: { requestInput: missingRequests ? null : bytes(requests, 'inputBytes'),
      requestOutput: missingRequests ? null : bytes(requests, 'outputBytes'),
      toolInput: bytes(tools, 'inputBytes'), toolOutput: bytes(tools, 'outputBytes'), observations: bytes(observations, 'outputBytes') },
  }
}

export function analyzeBatch(batch, expectedVersion) {
  assert.ok(typeof expectedVersion === 'string' && expectedVersion.trim() && batch.version === expectedVersion, 'wrong version')
  uniqueId(new Set(), batch.batchId)
  assert.ok(Array.isArray(batch.runs) && batch.runs.length)
  const ids = new Set()
  const runs = batch.runs.map(run => {
    uniqueId(ids, run.taskId)
    return analyzeRun(batch, run)
  })
  return { batchId: batch.batchId, version: batch.version, runs }
}

export function analyzeBatches(batches, expectedVersion) {
  const ids = new Set(), tasks = new Set()
  return batches.map(batch => {
    uniqueId(ids, batch.batchId)
    // F+0 derives receipt tokens from taskId alone, not from the batch envelope.
    for (const run of batch.runs) uniqueId(tasks, run.taskId)
    return analyzeBatch(batch, expectedVersion)
  })
}
