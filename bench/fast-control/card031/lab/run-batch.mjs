import { pathToFileURL } from 'node:url'
import { runBatch } from './orchestrator.mjs'

// Lead-only real-machine entry. Requires explicit pinned side-by-side Desktop runtimeDir; builds both components from the reviewed archive.
export function parseArgs(argv) {
  const opts = Object.create(null)
  for (let i = 0; i < argv.length; i += 2) {
    const k = argv[i], v = argv[i + 1]
    if (!k?.startsWith('--') || !v?.trim() || v.startsWith('--')) throw new Error('bad CLI flag at ' + k)
    if (Object.hasOwn(opts, k.slice(2))) throw new Error('duplicate CLI flag: ' + k)
    opts[k.slice(2)] = v
  }
  const allowed = ['revision','runtime-dir','work-dir','evidence-dir','batch-id']
  for (const k of Object.keys(opts)) if (!allowed.includes(k)) throw new Error('unsupported flag: ' + k)
  return {
    revision: opts['revision'], runtimeDir: opts['runtime-dir'],
    mainRepo: process.cwd(), workDir: opts['work-dir'], evidenceDir: opts['evidence-dir'],
    batchId: opts['batch-id'],
  }
}

export async function runCli(run) {
  try {
    const opts = parseArgs(process.argv.slice(2))
    const report = await run(opts)
    console.log(JSON.stringify({ ok: report.ok, completedCount: report.completedCount, stoppedAtIndex: report.stoppedAtIndex, evidenceDir: report.evidenceDir }))
    if (!report.ok) process.exitCode = 1
  } catch (e) {
    console.error('PREFLIGHT_OR_RUN_REFUSED:', e.message)
    process.exitCode = 2
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await runCli(runBatch)
}
