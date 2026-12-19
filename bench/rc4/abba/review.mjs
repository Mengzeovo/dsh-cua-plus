// Read-only, no ambient result directory, no automatic authorization of restricted records.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { review } from './batch.mjs'

assert.equal(process.argv.length, 3, 'usage: review.mjs path/to/batch.json')
const path = resolve(process.argv[2])
const batch = JSON.parse(readFileSync(path, 'utf8'))
const reports = []
for (const { id, variant } of batch.slots) {
  assert.match(id, /^rc4-[a-f0-9]{8}-[a-f0-9]{4}$/)
  const dir = join(dirname(path), id)
  const read = name => JSON.parse(readFileSync(join(dir, name), 'utf8'))
  if (!existsSync(join(dir, 'report.json'))) continue
  const r = read('report.json')
  assert.equal(r.id, id)
  if (r.ok) {
    assert.deepEqual(read('guest.json'), r.guest)
    assert.deepEqual(read('doctor.json'), r.doctor)
    if (variant !== 'A') assert.ok(readFileSync(join(dir, 'build.log'), 'utf8').includes(`backend=${r.build.backendRevision}`))
  }
  reports.push(r)
}
const result = review(batch, reports)
const expected = result.runs[0].audit.expected
for (const run of result.runs) delete run.audit.expected
console.log(JSON.stringify({ expected, ...result }, null, 2))
if (!result.complete) process.exitCode = 1
