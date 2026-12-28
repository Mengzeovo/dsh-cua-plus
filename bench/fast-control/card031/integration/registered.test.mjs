import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { skipHost } from '../../forms-host/fixture.mjs'

test('registered Card031: both arms use real scoped tools, measure independent notification and reject false success',
  { skip: skipHost }, () => {
    const file = fileURLToPath(new URL('run-registered.mjs', import.meta.url))
    const run = spawnSync(process.execPath, [file], { encoding: 'utf8', windowsHide: true, timeout: 90000 })
    assert.equal(run.status, 0, run.error?.message || run.stderr)
    const rows = run.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line))
    assert.equal(rows.length, 15)
    assert.equal(new Set(rows.map(row => row.timeline.taskId)).size, 15)
    assert.equal(new Set(rows.map(row => row.timeline.batchId)).size, 1)
    assert.equal(rows.filter(row => row.verified).length, 4)
    const cases = rows.filter(row => row.side === 'S' && row.fault)
    assert.deepEqual(cases.map(row => [row.fault, row.writes, row.confirms, row.methods.at(-1), row.cleanup]), [
      ['invoke-foreground', 3, 1, 'invoke', true],
      ['invoke-absent', 3, 1, 'invoke', true],
      ['invoke-invalid', 3, 1, 'invoke', true],
      ['after-idle', 3, 1, 'getState', true],
    ])
    for (const row of cases) {
      const tools = row.timeline.events.filter(e => e.kind === 'tool-end')
      assert.deepEqual(tools.map(e => e.isError), [false, row.fault !== 'after-idle'])
    }
    assert.deepEqual(cases.map(row => row.businessFailure), [
      { stage: 'invoke', reason: 'unconfirmed', after: 'idle-below-minimum',
        confirmation: { resultObserved: true, dispatched: true, foregroundChanged: true, readback: 'not-started' } },
      ...['absent', 'invalid'].map(foregroundField => ({
        stage: 'invoke', reason: 'unconfirmed', after: 'idle-below-minimum',
        confirmation: { resultObserved: true, dispatched: true, foregroundChanged: 'unknown', foregroundField, readback: 'not-started' },
      })),
      { stage: 'after', reason: 'check-failed', after: 'idle-below-minimum',
        confirmation: { resultObserved: true, dispatched: true, foregroundChanged: false, readback: 'receipt-seen' } },
    ])
  })
