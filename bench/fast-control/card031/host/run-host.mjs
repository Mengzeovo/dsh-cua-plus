import { pathToFileURL } from 'node:url'
import { win32 } from 'node:path'
import { prepareGuest } from '../driver/guest.mjs'
import { checkRegistration } from '../driver/driver.mjs'
import {
  SIGNAL_TIMEOUT_MS, selectConnectionAgent, resolvePatchFiles, checkConsentEnv,
  resolveAsarScopeDir, validateLaunch,
} from './host.mjs'

const sleep = ms => new Promise(r => setTimeout(r, ms))
const errText = error => error?.code === 'ERR_ASSERTION' ? 'ASSERTION_FAILED' : 'HOST_CLEANUP_FAILED'

export async function defaultLoadApis(scopeDir) {
  const { runProfile } = await import(pathToFileURL(win32.join(scopeDir, 'dsh/lib/profile-boot.js')).href)
  const { loadLayeredEnv } = await import(pathToFileURL(win32.join(scopeDir, 'dsh-app-boot/lib/index.js')).href)
  return { runProfile, loadLayeredEnv }
}

export async function startHostRuntime({
  root, side, pins, doctor, env = process.env,
  loadApis = defaultLoadApis, checkReg = checkRegistration, prepare = prepareGuest,
  agentTimeoutMs = 20000, signalTimeoutMs = SIGNAL_TIMEOUT_MS,
}) {
  if (signalTimeoutMs !== SIGNAL_TIMEOUT_MS) throw new Error('OUTER_SIGNAL_MUST_BE_45000')
  checkConsentEnv(env)
  const patchFiles = resolvePatchFiles(side, root, env)
  const tagged = async (stage, fn) => {
    try { return await fn() }
    catch (error) { error.hostStage ??= stage; throw error }
  }
  const { runProfile, loadLayeredEnv } = await loadApis(resolveAsarScopeDir(root, env))
  const app = await tagged('boot', () => runProfile({ environment: loadLayeredEnv('dsh'), profile: 'cua-mcp', patchFiles, args: [] }))
  let disposePromise = null
  const dispose = () => disposePromise ??= (async () => {
    const out = {}
    out.releaseStartAt = performance.now()
    try {
      const programs = app.ctx.get('cuaPrograms')
      if (programs?.release && runtimeAgent) await programs.release(runtimeAgent)
    } catch (error) { out.releaseError = errText(error) }
    out.releaseEndAt = performance.now()
    out.shutdownStartAt = performance.now()
    try { await app.shutdown.shutdown(0) } catch (error) { out.shutdownError = errText(error) }
    out.shutdownEndAt = performance.now()
    return out
  })()
  let runtimeAgent = null
  try {
    const ctx = app.ctx
    const deadline = Date.now() + agentTimeoutMs
    while (true) {
      const list = ctx.agents?.list?.() ?? []
      const matches = list.filter(a => String(a?.session?.id ?? '').startsWith('cua-mcp-'))
      if (matches.length > 1) {
        try { selectConnectionAgent(list) } catch (error) { error.hostStage = 'agent'; throw error }
      }
      if (matches.length === 1) { runtimeAgent = selectConnectionAgent(list); break }
      if (Date.now() >= deadline) {
        try { selectConnectionAgent(list) } catch (error) { error.hostStage = 'agent'; throw error }
      }
      await sleep(25)
    }
    await tagged('registration', () => ctx.get('cuaPrograms')?.awaitReady?.())
    await tagged('registration', async () => checkReg(ctx, runtimeAgent, side))
    // prepareGuest runs before onReady/target launch and receives pins (including batchId) verbatim.
    const runOnce = await tagged('prepare', async () => prepare({ pins, doctor }))
    return { ctx, agent: runtimeAgent, runOnce, dispose, dshVersion: ctx.get('profileContext')?.runtimeVersion ?? null,
      registration: { side, cua_run_code: true, cua_fast_form: side === 'P' } }
  } catch (error) {
    const cleanupClock = await dispose().catch(() => ({}))
    if (error && typeof error === 'object') error.hostClock = { ...cleanupClock, note: 'performance.now() in host process; not external process exit time' }
    throw error
  }
}

// Function API (also usable by tests or lab wrappers supplying their own onReady callback).
export async function runHostTask({
  pins, doctor, onReady, root, side, scenario, taskId, env = process.env,
  loadApis, checkReg, prepare,
}) {
  const runtime = await startHostRuntime({ root, side, pins, doctor, env, loadApis, checkReg, prepare })
  const runStartAt = performance.now()
  try {
    const rawLaunch = await onReady({ hostPid: process.pid })
    const launch = validateLaunch(rawLaunch, { taskId, scenario })
    const report = await runtime.runOnce({ ctx: runtime.ctx, agent: runtime.agent, signal: AbortSignal.timeout(SIGNAL_TIMEOUT_MS), launch })
    const runEndAt = performance.now()
    const cleanupClock = await runtime.dispose()
    return { report, registration: runtime.registration, dshVersion: runtime.dshVersion,
      batchId: pins.batchId ?? null,
      hostClock: { runStartAt, runEndAt, ...cleanupClock, note: 'performance.now() in host process; not external process exit time' } }
  } catch (error) {
    const runEndAt = performance.now()
    const cleanupClock = await runtime.dispose().catch(() => ({}))
    error.hostClock = { runStartAt, runEndAt, ...cleanupClock, note: 'performance.now() in host process; not external process exit time' }
    throw error
  }
}
