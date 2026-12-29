// One real registry / offline PTC per case. No inherited VM selector or model session.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'

const file = fileURLToPath(new URL('registered.mjs', import.meta.url))
const exe = process.env.DSH_NODE_EXECUTABLE || process.env.DSH_ELECTRON_EXECUTABLE
const revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
const batch = randomUUID()
const positive = [['S', 'clear'], ['P', 'clear'], ['P', 'delayed'], ['S', 'delayed']]
const faults = ['version', 'mixed', 'window', 'revoked', 'cancel', 'stale', 'cleanup']
const observations = ['invoke-foreground', 'invoke-absent', 'invoke-null', 'invoke-invalid', 'after-idle']
  .map(fault => ['S', 'clear', fault])
const negative = [...faults.map(fault => ['P', 'clear', fault]), ['S', 'clear', 'stale']]
for (const spec of [...positive, ...negative, ...observations, ['P', 'clear', 'after-idle']]) {
  const result = spawnSync(exe, ['--expose-internals', file, batch, revision, ...spec], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', timeout: 45000, windowsHide: true,
  })
  if (result.stderr) process.stderr.write(result.stderr)
  assert.equal(result.status, 0, result.error?.message ?? spec.join(' '))
  const row = JSON.parse(result.stdout)
  assert.equal(row.timeline.batchId, batch)
  assert.equal(row.timeline.version, revision)
  console.log(JSON.stringify(row))
}
