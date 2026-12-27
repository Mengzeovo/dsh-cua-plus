function requireId(id) {
  if (typeof id !== 'string' || !id.trim()) throw new Error('missing id')
}

function start(table, id, row, event) {
  requireId(id)
  if (table.has(id)) throw new Error('duplicate start')
  if (event.inputBytes !== undefined) row.inputBytes = event.inputBytes
  table.set(id, row)
}

// Import one normalized offline trace in event order, not raw DSH session records.
export function readHost(events) {
  if (!Array.isArray(events)) throw new Error('expected events')
  const first = events[0]
  if (events.length) {
    requireId(first.taskId)
    requireId(first.batchId)
    requireId(first.version)
  }
  let previous = 0
  const requests = new Map()
  const tools = new Map()
  for (const e of events) {
    const { kind, at, requestId, toolId, role, phase, source } = e
    if (e.taskId !== first.taskId || e.batchId !== first.batchId || e.version !== first.version) {
      throw new Error('mixed trace identity')
    }
    if (!Number.isFinite(at) || at < previous) throw new Error('invalid event time or order')
    previous = at
    for (const bytes of [e.inputBytes, e.outputBytes]) {
      if (bytes !== undefined && (!Number.isSafeInteger(bytes) || bytes < 0)) throw new Error('invalid byte count')
    }
    if (kind === 'request.start') {
      if (source !== 'fixture' && source !== 'stub') throw new Error('invalid offline request source')
      const valid = role === 'main' ? ['plan', 'replan', 'report'].includes(phase) : role === 'aux' && phase === 'judge'
      if (!valid) throw new Error('invalid request role or phase')
      start(requests, requestId, { requestId, role, phase, source, start: at }, e)
    } else if (kind === 'tool.start') {
      const tool = { toolId, start: at }
      if (requestId !== undefined) {
        const plan = requests.get(requestId)
        if (plan?.end === undefined || plan.role !== 'main' || !['plan', 'replan'].includes(plan.phase)) {
          throw new Error('tool requires a completed plan')
        }
        tool.requestId = requestId
      }
      start(tools, toolId, tool, e)
    } else if (kind === 'request.end' || kind === 'tool.end') {
      const row = kind === 'request.end' ? requests.get(requestId) : tools.get(toolId)
      if (!row || row.end !== undefined) throw new Error('unmatched or duplicate end')
      row.end = at
      if (e.outputBytes !== undefined) row.outputBytes = e.outputBytes
    }
  }
  return { requests: completed(requests), tools: completed(tools) }
}

function completed(table) {
  const rows = [...table.values()]
  if (rows.some(row => row.end === undefined)) throw new Error('missing end')
  return rows
}
