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
    assert.equal(rows.length, 18)
    assert.equal(new Set(rows.map(row => row.timeline.taskId)).size, rows.length)
    assert.equal(new Set(rows.map(row => row.timeline.batchId)).size, 1)
    assert.ok(rows.every(row => row.verificationScope === 'functional'))
    assert.equal(rows.filter(row => row.verified).length, 9)
    assert.deepEqual(rows.filter(row => row.fault === 'stale').map(row => [row.side, row.confirms, row.verified]),
      [['P', 1, false], ['S', 1, false]])
    const cases = rows.filter(row => row.fault?.startsWith('invoke-') || row.fault === 'after-idle')
    assert.deepEqual(cases.map(row => [row.side, row.fault, row.afterIdleMs, row.confirmation.foregroundChanged,
      row.confirmation.foregroundField, row.verified]), [
      ['S', 'invoke-foreground', 1219, true, undefined, true],
      ['S', 'invoke-absent', 1234, 'unknown', 'absent', true],
      ['S', 'invoke-null', 1219, null, undefined, true],
      ['S', 'invoke-invalid', 1219, 'unknown', 'invalid', false],
      ['S', 'after-idle', 1219, false, undefined, true],
      ['P', 'after-idle', 1219, false, undefined, true],
    ])
    for (const row of cases) {
      const invalid = row.fault === 'invoke-invalid'
      const tools = row.timeline.events.filter(e => e.kind === 'tool-end')
      assert.deepEqual(tools.map(e => e.isError), [false, invalid])
      assert.deepEqual([row.writes, row.confirms, row.cleanup], [3, 1, true])
      assert.equal(row.methods.at(-1), invalid ? 'invoke' : 'getState')
      assert.equal(row.confirmation.readback, invalid ? 'not-started' : 'receipt-seen')
      assert.deepEqual(row.businessFailure, invalid ? {
        stage: 'program', reason: 'call-failed', confirmation: row.confirmation, after: 'passed',
      } : undefined)
    }
  })
