import timers from 'node:timers/promises'
import { syncBuiltinESMExports } from 'node:module'
import { mock } from 'node:test'
import { snapshot } from '../forms/receipt.mjs'

const target = { appHandle: 'app-X', windowId: '123' }
const lease = { ...target, guardId: '23e645ac-a01f-4132-ab04-05dc82258b69', baselineForegroundRoot: 456, active: true, stopped: false }

// Serial, process-local synthetic clock. No UIA/timer jitter or CPU time in the virtual timestamps.
export async function trial(create, { fieldMs = 0, receiptMs = 0, timeoutMs = 15000, intervals }, id = '0001') {
  let now = 0, value = '', confirmedAt, received, checks = 0, readBytes = 0
  const writes = [], readsAt = []
  const plan = { enabled: true, taskId: 'wait-' + id, ...target, field: 'textB', value: 'case-' + id,
    confirm: 'submitB', receipt: 'ok-case-' + id, timeoutMs }
  const run = create({
    bridge: {
      async arm() { return lease },
      async status() { checks++; return snapshot(lease, writes) },
      async cancel() {},
      async disarm() { return { ...lease, active: false } },
    },
    bind: () => async (method, p) => {
      if (method === 'getState') {
        readsAt.push(now)
        const field = now >= fieldMs ? 'textB' : 'pending'
        const text = confirmedAt !== undefined && now - confirmedAt >= receiptMs ? 'ok-' + received : 'ready'
        const tree = ['- [42/5] Window "sample"',
          `  - [42/11] Edit valueWritable=true selectionWritable=true "${field}" = "${value}" automationId="textB"`,
          '  - [42/12] Button "submitB" automationId="submitB" patterns=["Invoke"]',
          `  - [42/13] Text "${text}"`].join('\r\n')
        const state = { ...target, tree, snapshotId: 'v-' + readsAt.length, truncated: false, hasUnreadableElements: false,
          windows: [{ windowId: '123', title: 'sample', isOnScreen: true }] }
        readBytes += Buffer.byteLength(JSON.stringify(state))
        return state
      }
      writes.push(method)
      if (method === 'setValue' && p.elementId === '42/11') value = p.value
      if (method === 'invoke' && p.elementId === '42/12') { confirmedAt = now; received = value; tick = 0 }
      return { dispatched: true, foregroundChanged: false }
    },
  })
  const expiry = new AbortController()
  let deadline = Infinity, tick = 0
  const hooks = []
  try {
    hooks.push(mock.method(performance, 'now', () => now))
    hooks.push(mock.method(AbortSignal, 'timeout', ms => {
      deadline = now + ms
      return expiry.signal
    }))
    hooks.push(mock.method(timers, 'setTimeout', async (ms, _, { signal }) => {
      signal.throwIfAborted()
      // Optional counterfactual clock: restart at confirmation and repeat the last spacing.
      const elapsed = intervals ? intervals[Math.min(tick++, intervals.length - 1)] : ms
      now = Math.min(now + elapsed, deadline)
      if (now === deadline) expiry.abort(new DOMException('Timeout', 'TimeoutError'))
      signal.throwIfAborted()
    }))
    syncBuiltinESMExports()
    const result = await run(plan, { agent: {}, signal: new AbortController().signal })
    return { result, readsAt, writes, received, checks, readBytes, waitMs: now }
  } finally {
    for (const hook of hooks) hook.mock.restore()
    syncBuiltinESMExports()
  }
}
