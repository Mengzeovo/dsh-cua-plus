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
    assert.equal(rows.length, 13)
    assert.equal(new Set(rows.map(row => row.timeline.taskId)).size, 13)
    assert.equal(new Set(rows.map(row => row.timeline.batchId)).size, 1)
    assert.equal(rows.filter(row => row.verified).length, 4)
    const pair = rows.filter(row => row.side === 'S' && row.fault)
    assert.deepEqual(pair.map(row => [row.fault, row.writes, row.confirms, row.methods.at(-1), row.cleanup]), [
      ['invoke-foreground', 3, 1, 'invoke', true],
      ['after-idle', 3, 1, 'getState', true],
    ])
    assert.deepEqual(pair.map(row => row.businessFailure), [
      { stage: 'invoke', reason: 'unconfirmed', after: 'idle-below-minimum',
        confirmation: { resultObserved: true, dispatched: true, foregroundChanged: true, readback: 'not-started' } },
      { stage: 'after', reason: 'check-failed', after: 'idle-below-minimum',
        confirmation: { resultObserved: true, dispatched: true, foregroundChanged: false, readback: 'receipt-seen' } },
    ])
  })
