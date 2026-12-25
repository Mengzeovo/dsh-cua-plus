// Only the isolated plugin owns business writes. This client observes, requests one sealed batch, then observes again.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { checkPrefix05, guard05Command, values05 } from './guard05-contract.mjs'
import { runMonitoredPair } from './pair-scene.mjs'

export function runGuard05(args) {
  return runMonitoredPair(args, { kind: 'guard05', checkPrefix: checkPrefix05, expected: id => values05(id)[1], perform })
}

async function perform({ id, cua, row, file, request }) {
  const { code, description } = guard05Command(id)
  assert.ok(!existsSync(file('result.json')))
  writeFileSync(file('request.json'), JSON.stringify(request), { flag: 'wx' })
  try {
    await cua.run(code, description, 45000)
  } finally {
    if (existsSync(file('result.json'))) row.result = JSON.parse(readFileSync(file('result.json'), 'utf8'))
  }
  assert.equal(row.result?.report?.outcome, 'verified-completed')
  assert.ok(row.result.report.guardDisarmed && row.result.report.guardHookCoverageOk)
}
