// Electron main script via: DeepSeek Harness.exe --expose-internals entry.mjs --profile cua-mcp [--patch ...]
// stdout belongs exclusively to dsh-cua-mcp MCP stdio. Control lines go to stderr (prefix CARD031_HOST ) and atomic files.
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { validateConfig, atomicWriteJson, waitForLaunch, SIGNAL_TIMEOUT_MS } from './host.mjs'
import { startHostRuntime } from './run-host.mjs'

const errText = error => /^[A-Z][A-Z0-9_]{1,63}$/.test(error?.message) ? error.message : 'HOST_FAILURE'

export async function runEntry({
  env = process.env,
  startHost = startHostRuntime,
  writeReady = atomicWriteJson,
  log = line => process.stderr.write(line + '\n'),
} = {}) {
  const rawPath = env.CARD031_LAB_CONFIG
  let config, resultPath, runtime
  const emit = payload => log('CARD031_HOST ' + JSON.stringify(payload))
  try {
    if (!rawPath) throw new Error('CARD031_LAB_CONFIG_REQUIRED')
    const rawText = rawPath.startsWith('{') ? rawPath : readFileSync(rawPath, 'utf8')
    config = validateConfig(JSON.parse(rawText))
    resultPath = config.resultPath

    // 1. Real profile boot + connection Agent + original consent chain + checkRegistration + prepareGuest BEFORE target launch.
    try { runtime = await startHost(config) }
    catch (error) {
      throw Object.assign(error instanceof Error ? error : new Error(String(error)), { stage: error?.hostStage ?? 'prepare' })
    }
    const readyInfo = { type: 'ready', pid: process.pid, side: config.side, taskId: config.taskId, batchId: config.pins.batchId ?? null }
    try { writeReady(config.readyPath, readyInfo); emit(readyInfo) }
    catch (error) { error.stage = 'ready'; error.hostClock = await runtime.dispose(); throw error }

    // 2. Lab starts Card031 independently only after ready, then writes launch file atomically.
    let launch
    try { launch = await waitForLaunch({ launchPath: config.launchPath, expected: config, timeoutMs: 30000 }) }
    catch (error) {
      const cleanupClock = await runtime.dispose()
      const failure = { ok: false, stage: 'launch', report: null, error: errText(error), batchId: config.pins.batchId ?? null,
        hostClock: { ...cleanupClock, note: 'performance.now() in host process; not external process exit time' } }
      atomicWriteJson(resultPath, failure)
      emit({ type: 'error', stage: 'launch', error: errText(error) })
      return { exitCode: 1, result: failure }
    }

    // 3. Single outer 45s signal; business 6000ms/80 untouched; no retries, no force kill.
    const runStartAt = performance.now()
    let report = null, runError = null
    try {
      report = await runtime.runOnce({
        ctx: runtime.ctx, agent: runtime.agent, signal: AbortSignal.timeout(SIGNAL_TIMEOUT_MS), launch,
      })
    } catch (error) { runError = errText(error) }
    const runEndAt = performance.now()
    const cleanupClock = await runtime.dispose()
    const ok = !runError && !cleanupClock.releaseError && !cleanupClock.shutdownError && report?.verified === true
    const result = { ok, report: report ?? null, error: runError, batchId: config.pins.batchId ?? null,
      hostClock: { runStartAt, runEndAt, ...cleanupClock, note: 'performance.now() in host process; not external process exit time' } }
    atomicWriteJson(resultPath, result)
    emit({ type: 'done', ok, verified: report?.verified === true })
    return { exitCode: ok ? 0 : 1, result }
  } catch (error) {
    const stage = error?.stage ?? 'entry-config'
    const failure = { ok: false, stage, report: null, error: errText(error), batchId: config?.pins?.batchId ?? null,
      hostClock: error.hostClock ?? null }
    if (resultPath) { try { atomicWriteJson(resultPath, failure) } catch {} }
    emit({ type: 'error', stage, error: errText(error) })
    return { exitCode: 2, result: failure }
  }
}

export async function main() {
  const { exitCode } = await runEntry()
  process.exit(exitCode)
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main()
