import assert from 'node:assert/strict'

// The host receives only request. Expectations are built before dispatch, never from the report.
const success = { outcome: 'verified', steps: 4, edits: 3, confirm: true }
const rejected = { outcome: 'handoff', steps: 0, edits: 0, confirm: false }
const cases = [
  ['normal', 0, success],
  ['normal', 1, success],
  ['normal', 2, success],
  ['delayed', 0, success],
  ['static-label', 0, success],
  ['third-denied', 0, { outcome: 'handoff', steps: 2, edits: 2, confirm: false, denied: 1 }],
  ['missing-receipt', 0, { outcome: 'unknown', steps: 3, edits: 3, confirm: true }],
  ['cancel', 0, { errorCode: 'ABORTED', edits: 2, confirm: false }],
  ['duplicate-field', 0, rejected],
  ['unauthorized-label', 0, rejected],
  ['stale-receipt', 0, { ...rejected, stale: true }],
]

export function trials(round) {
  return cases.map(([scenario, branches, expected], index) => {
    const mark = `${round}${index}`
    const values = [`R031-01-${mark}`, `N031-02-${mark}`, `T031-03-${mark}`]
    const receipt = `OK-R031-${mark}`
    const args = {
      enabled: true, taskId: `trial-031-${mark}`, appHandle: 'app-X', windowId: '123',
      field: '编号', value: values[0],
      extraFields: [{ field: '备注', value: values[1] }, { field: '标题', value: values[2] }],
      confirm: '确认', receipt, timeoutMs: 2000,
    }
    if (branches > 0) {
      args.fieldChoices = ['文号', '名称']
      args.route = 'kimi-coding/k3.2-flash'
    }
    if (branches === 2) args.confirmChoices = ['Verify', 'Confirm']
    return { request: { args, scenario }, branches, values, receipt, expected: { ...expected } }
  })
}

export function checkReceipt({ branches, values, receipt, expected }, received) {
  const first = branches ? '文号' : '编号'
  const fields = { [first]: '', 备注: '', 标题: '' }
  if (branches) fields.名称 = ''
  const writes = [first, '备注', '标题'].slice(0, expected.edits).map((field, i) => ({ field, value: values[i] }))
  for (const { field, value } of writes) fields[field] = value
  assert.deepEqual(received.fields, fields)
  assert.deepEqual(received.writes, writes)
  assert.deepEqual(received.confirmations, expected.confirm ? [branches === 2 ? 'Confirm' : '确认'] : [])
  assert.deepEqual(received.atConfirmation, expected.confirm ? [fields] : [])
  const initial = expected.stale ? receipt : null
  assert.equal(received.initialReceipt, initial)
  assert.equal(received.receipt, expected.outcome === 'verified' ? receipt : initial)
}
