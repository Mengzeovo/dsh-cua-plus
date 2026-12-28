import { pathToFileURL } from 'node:url'
import { runBatch } from './orchestrator.mjs'

// Lead-only real-machine entry. Requires explicit side-by-side rc.4 runtimeDir and prebuilt plusDir.
export function parseArgs(argv) {
  const opts = {}
  for (let i = 0; i < argv.length; i += 2) {
    const k = argv[i], v = argv[i + 1]
    if (!k?.startsWith('--') || v === undefined) throw new Error('bad CLI flag at ' + k)
    opts[k.slice(2)] = v
  }
  return {
    revision: opts['revision'], runtimeDir: opts['runtime-dir'], plusDir: opts['plus-dir'],
    mainRepo: opts['main-repo'] ?? process.cwd(), workDir: opts['work-dir'], evidenceDir: opts['evidence-dir'],
    batchId: opts['batch-id'], targetExe: opts['target-exe'], hostEntryRel: opts['host-entry-rel'],
    labDir: opts['lab-dir'], vmxPath: opts['vmx-path'],
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const opts = parseArgs(process.argv.slice(2))
    const report = await runBatch(opts)
    console.log(JSON.stringify({ ok: report.ok, completedCount: report.completedCount, stoppedAtIndex: report.stoppedAtIndex, evidenceDir: report.evidenceDir }))
    if (!report.ok) process.exitCode = 1
  } catch (e) {
    console.error('PREFLIGHT_OR_RUN_REFUSED:', e.message)
    process.exitCode = 2
  }
}
