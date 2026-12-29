import { isDeepStrictEqual } from 'node:util'

const fail = reason => ({ verified: false, reason, receiptAt: null })
const steps = ['shown', 'ready', 'write', 'write', 'write', 'confirm', 'receipt', 'closed']

// This clock starts at the target's Shown event. It is not the driver's clock.
export function judgeReceipt(run) {
  const { taskId, scenario, appHandle, windowId, pid, events, observations } = run ?? {}
  if (typeof taskId !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(taskId) ||
      typeof appHandle !== 'string' || !appHandle.trim() || appHandle.length > 256 ||
      !['clear', 'delayed'].includes(scenario) || !Number.isSafeInteger(pid) || pid <= 0 ||
      typeof windowId !== 'string' || !/^[1-9][0-9]{0,19}$/.test(windowId)) return fail('INVALID_TARGET')
  if (!Array.isArray(events) || !Array.isArray(observations) || !observations.length) return fail('MISSING_EVIDENCE')
  if (events.length !== steps.length) return fail('INCOMPLETE_OR_EXTRA_EVENTS')
  let last = 0
  for (const [i, event] of events.entries()) {
    if (event?.windowId !== windowId || event.pid !== pid || event.taskId !== taskId || event.scenario !== scenario) {
      return fail('WRONG_TARGET')
    }
    if (event.seq !== i + 1 || event.kind !== steps[i]) return fail('UNEXPECTED_EVENT')
    if (!Number.isFinite(event.at) || event.at < last) return fail('INVALID_TIME')
    last = event.at
  }
  const [shown, ready, first, second, third, confirm, receipt, closed] = events
  if (shown.at !== 0) return fail('INVALID_TIME')
  const fields = { 编号: '', 备注: '', 标题: '' }
  const marker = `OK-R031-${taskId}`
  const delayed = scenario === 'delayed'
  if (!matches(shown, delayed ? { ...fields, 标题: null } : fields) || !matches(ready, fields)) return fail('NOT_EMPTY')
  if (delayed) {
    const start = ready.delayStartedAt
    if (!Number.isFinite(start) || start < shown.at || start > ready.at) return fail('INVALID_TIME')
    if (ready.at - start < 3000) return fail('EARLY_READY')
  }
  const writes = [
    [first, '编号', `R031-01-${taskId}`],
    [second, '备注', `N031-02-${taskId}`],
    [third, '标题', `T031-03-${taskId}`],
  ]
  for (const [write, field, value] of writes) {
    fields[field] = value
    if (write.field !== field || write.value !== value || !matches(write, fields)) return fail('UNEXPECTED_WRITE')
  }
  if (confirm.button !== '确认' || !matches(confirm, fields)) return fail('UNEXPECTED_CONFIRM')
  if (receipt.value !== marker || !matches(receipt, fields, marker) || !matches(closed, fields, marker)) {
    return fail('MISSING_OR_UNSTABLE_RECEIPT')
  }

  // The observed writes count includes the click. Its result can become visible later.
  const required = [[ready, 0], [first, 1], [second, 2], [third, 3], [receipt, 4]]
  if (delayed) required.unshift([shown, 0])
  const pending = [confirm, 4]
  let previous, next = 0
  for (const frame of observations) {
    if (frame?.windowId !== windowId || frame.appHandle !== appHandle) return fail('WRONG_TARGET')
    if (readback(frame, previous)) continue
    if (readback(frame, required[next])) previous = required[next++]
    else if (previous?.[0] === third && readback(frame, pending)) previous = pending
    else return fail('UNEXPECTED_READBACK')
  }
  if (next !== required.length) return fail('MISSING_READBACK')
  return { verified: true, reason: null, receiptAt: receipt.at }
}

function readback(frame, step) {
  return step && frame.writes === step[1] && matches(frame, step[0].fields, step[0].receipt)
}

function matches(row, fields, receipt = null) {
  return isDeepStrictEqual(row.fields, fields) && row.receipt === receipt
}
