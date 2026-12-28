import { pathToFileURL } from 'node:url'
import { runStockOnce } from './orchestrator.mjs'
import { runCli } from './run-batch.mjs'

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await runCli(runStockOnce)
}
