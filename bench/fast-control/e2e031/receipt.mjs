import { isDeepStrictEqual } from 'node:util'
import { AssertionError } from 'node:assert'
import { checkReceipt } from '../accept031/receipt.mjs'

const fail = reason => ({ verified: false, reason, receiptAt: null })
const labels = ['编号', '备注', '标题']
const actions = new Set(['observe', 'write', 'confirm', 'receipt', 'cancel', 'denied'])
export const isReceiptEvent = kind => actions.has(kind)

// The batch reader binds host spans and version. Judge only the independent F+0 evidence.
export function judgeReceipt({ taskId, events, received }) {
  if (!Array.isArray(events) || typeof taskId !== 'string' || !taskId.trim()) return fail('MISSING_TASK')
  const values = [`R031-01-${taskId}`, `N031-02-${taskId}`, `T031-03-${taskId}`]
  const receipt = `OK-R031-${taskId}`
  const fields = { 编号: '', 备注: '', 标题: '' }
  let edits = 0, observed = false
  let confirmed = false, receiptAt = null, visible = false, last = 0
  for (const event of events) {
    if (!isReceiptEvent(event.kind)) continue
    if (event.taskId !== taskId || typeof event.toolId !== 'string' || !event.toolId.trim() ||
        ('appHandle' in event && event.appHandle !== 'app-X') || ('windowId' in event && event.windowId !== '123')) {
      return fail('WRONG_TARGET')
    }
    if (!Number.isFinite(event.at) || event.at < last) return fail('INVALID_TIME')
    last = event.at
    if (event.kind === 'cancel') return fail('CANCELLED')
    if (event.kind === 'denied') return fail('DENIED')
    if (event.kind === 'observe') {
      if (!isDeepStrictEqual(event.fields, fields)) return fail('FIELD_MISMATCH')
      // The receiver can log delivery before the UI displays it. Once visible it must persist.
      if (event.receipt === receipt && receiptAt !== null) visible = true
      else if (event.receipt !== null || visible) return fail('UNEXPECTED_RECEIPT')
      observed = true
    } else if (event.kind === 'write') {
      if (!observed || edits === labels.length || event.field !== labels[edits] || event.value !== values[edits]) {
        return fail('UNEXPECTED_WRITE')
      }
      fields[event.field] = values[edits++]
      observed = false
    } else if (event.kind === 'confirm') {
      if (!observed || edits !== labels.length || confirmed || ('button' in event && event.button !== '确认')) {
        return fail('UNEXPECTED_CONFIRM')
      }
      confirmed = true
    } else if (event.kind === 'receipt') {
      if (!confirmed || receiptAt !== null || event.value !== receipt) return fail('UNEXPECTED_RECEIPT')
      receiptAt = event.at
    }
  }
  if (receiptAt === null) return fail(confirmed ? 'UNKNOWN_AFTER_CONFIRM' : 'MISSING_CONFIRM')
  if (!visible) return fail('MISSING_READBACK')
  if (!received) return fail('MISSING_RECEIVER')
  try {
    const expected = { outcome: 'verified', edits: 3, confirm: true }
    checkReceipt({ branches: 0, values, receipt, expected }, received)
  } catch (error) {
    if (!(error instanceof AssertionError)) throw error
    return fail('RECEIPT_MISMATCH')
  }
  return { verified: true, reason: null, receiptAt }
}
