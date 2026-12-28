// Offline only. Emit one JSON object; stdout is reserved for the importing analysis and evidence tools.
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runHost } from '../forms-host/fixture.mjs'
import { comparisonV1, runBatch } from './protocol.mjs'

const [mode, format, flag, ...rest] = process.argv.slice(2)
if (!['ptc', 'dedicated'].includes(mode) || !['plain', 'compact'].includes(format) ||
    (flag !== undefined && flag !== '--smoke') || rest.length) {
  throw new Error('Usage: node bench/fast-control/perf031/measure.mjs <ptc|dedicated> <plain|compact> [--smoke]')
}
// Fail fast on a missing or stale baseline before opening an isolated runtime.
await import('./steps.mjs')

// Identify local sources even before the integration commit. Do not use HEAD as a proxy for a dirty tree.
function fingerprint(...dirs) {
  const digest = createHash('sha256')
  for (const dir of dirs) {
    const path = fileURLToPath(new URL(dir, import.meta.url))
    for (const file of readdirSync(path).filter(f => f.endsWith('.mjs') && !f.endsWith('.test.mjs')).sort()) {
      const bytes = readFileSync(join(path, file))
      digest.update(`${dir}/${file}:${bytes.length}:`).update(bytes)
    }
  }
  return `sha256:${digest.digest('hex')}`
}
const candidateId = () => fingerprint(...['forms', 'guard', 'model-route', 'sequence', 'context'].map(d => `../../../fast-control/${d}`))
const harnessId = () => fingerprint('.', '../forms-host', '../forms')
const candidate = candidateId(), harness = harnessId()
let hostVersion = null
function measuredHost(...args) {
  const samples = runHost(...args)
  hostVersion ??= samples[0]?.hostVersion
  if (!hostVersion || samples.some(s => s.hostVersion !== hostVersion)) throw new Error('Missing or mixed DSH build')
  return samples
}
const report = runBatch({ runId: randomBytes(4).toString('hex'), mode, candidate,
  compactContext: format === 'compact', smoke: flag === '--smoke' }, measuredHost)
if (candidate !== candidateId() || harness !== harnessId()) throw new Error('Measurement invalid: local source changed during batch')
report.harness = harness
report.environment = { node: process.versions.node, platform: process.platform, arch: process.arch,
  host: report.batchError ? null : hostVersion, receiver: 'synthetic', transport: 'in-memory' }
report.comparison = comparisonV1
process.stdout.write(JSON.stringify(report) + '\n')
if (report.batchError || report.pairs.some(p => !p.base.ok || !p.candidate.ok)) process.exitCode = 1
