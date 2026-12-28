// Electron main script via: DeepSeek Harness.exe --expose-internals entry.mjs --profile cua-mcp [--patch ...]
// stdout belongs exclusively to dsh-cua-mcp MCP stdio. Control lines go to stderr (prefix CARD031_HOST ) and atomic files.
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { validateConfig, atomicWriteJson, waitForLaunch } from './host.mjs'
import { runHostTask, startHostRuntime } from './run-host.mjs'

const errText = error => /^[A-Z][A-Z0-9_]{1,63}$/.test(error?.message) ? error.message : 'HOST_FAILURE'

export async function runEntry({
  env = process.env,
  startHost = startHostRuntime,
  writeReady = atomicWriteJson,
  log = line => process.stderr.write(line + '\n'),
} = {}) {
  const rawPath = env.CARD031_LAB_CONFIG
  let config, resultPath
  const emit = payload => log('CARD031_HOST ' + JSON.stringify(payload))
  try {
    if (!rawPath) throw new Error('CARD031_LAB_CONFIG_REQUIRED')
    const rawText = rawPath.startsWith('{') ? rawPath : readFileSync(rawPath, 'utf8')
    config = validateConfig(JSON.parse(rawText))
    resultPath = config.resultPath

    const { report, batchId, hostClock } = await runHostTask({ ...config, startHost, env,
      async onReady({ hostPid, signal }) {
        const info = { type: 'ready', pid: hostPid, side: config.side, taskId: config.taskId, batchId: config.pins.batchId }
        try { writeReady(config.readyPath, info); emit(info) }
        catch (error) { error.stage = 'ready'; throw error }
        return waitForLaunch({ launchPath: config.launchPath, expected: config, timeoutMs: 30000, signal })
      },
    })
    const ok = !hostClock.releaseError && !hostClock.shutdownError && report?.verified === true
    const result = { ok, report: report ?? null, error: null, batchId, hostClock }
    atomicWriteJson(resultPath, result)
    emit({ type: 'done', ok, verified: report?.verified === true })
    return { exitCode: ok ? 0 : 1, result }
  } catch (error) {
    const stage = error?.stage ?? 'entry-config'
    const failure = { ok: false, stage, report: null, error: errText(error), batchId: config?.pins?.batchId ?? null,
      hostClock: error.hostClock ?? null }
    if (resultPath) { try { atomicWriteJson(resultPath, failure) } catch {} }
    emit({ type: 'error', stage, error: errText(error) })
    return { exitCode: ['run', 'launch'].includes(stage) ? 1 : 2, result: failure }
  }
}

export async function main() {
  const { exitCode } = await runEntry()
  process.exit(exitCode)
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main()
