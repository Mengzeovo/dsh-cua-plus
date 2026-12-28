import assert from 'node:assert/strict'
import { renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { win32 } from 'node:path'

// Single outer budget shared by the whole card run (lead rule: no 90s extension or retry).
export const SIGNAL_TIMEOUT_MS = 45000

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const absWin = p => typeof p === 'string' && win32.isAbsolute(p)

export function validateConfig(raw) {
  assert.ok(isObj(raw), 'CONFIG_OBJECT')
  const { taskId, side, scenario, root, pins, doctor } = raw
  assert.ok(typeof taskId === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(taskId), 'CONFIG_TASK_ID')
  assert.ok(side === 'S' || side === 'P', 'CONFIG_SIDE')
  assert.ok(scenario === 'clear' || scenario === 'delayed', 'CONFIG_SCENARIO')
  assert.ok(absWin(root) && win32.normalize(root) === root && win32.basename(root) === 'card031-' + taskId, 'CONFIG_ROOT')
  assert.ok(isObj(pins) && pins.root === root && pins.side === side, 'CONFIG_PINS')
  assert.ok(isObj(doctor), 'CONFIG_DOCTOR')
  assert.equal(raw.signalTimeoutMs ?? SIGNAL_TIMEOUT_MS, SIGNAL_TIMEOUT_MS, 'OUTER_SIGNAL_MUST_BE_45000')
  const resultPath = raw.resultPath ?? win32.join(root, 'host-result.json')
  const launchPath = raw.launchPath ?? win32.join(root, 'host-launch.json')
  const readyPath = raw.readyPath ?? win32.join(root, 'host-ready.json')
  assert.ok(absWin(resultPath) && absWin(launchPath) && absWin(readyPath), 'CONFIG_PATHS')
  // pins is passed by reference and never rebuilt so pins.batchId reaches driver unchanged.
  return { taskId, side, scenario, root, pins, doctor, resultPath, launchPath, readyPath, signalTimeoutMs: SIGNAL_TIMEOUT_MS }
}

export function atomicWriteJson(filePath, value) {
  const tmp = `${filePath}.tmp-${process.pid}`
  try {
    writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { encoding: 'utf8', flag: 'w' })
    renameSync(tmp, filePath)
  } finally {
    try { unlinkSync(tmp) } catch {}
  }
}

// Uses the real connection Agent created and owned by dsh-cua-mcp, never a self-made or unconsented Agent.
export function selectConnectionAgent(agents) {
  assert.ok(Array.isArray(agents), 'AGENTS_LIST_REQUIRED')
  const matches = agents.filter(a => String(a?.session?.id ?? '').startsWith('cua-mcp-'))
  assert.equal(matches.length, 1, `CONNECTION_AGENT_COUNT:${matches.length}`)
  return matches[0]
}

export function validateLaunch(msg, expected) {
  const launch = msg?.launch ?? msg
  assert.ok(isObj(launch), 'LAUNCH_OBJECT')
  assert.equal(launch.taskId, expected.taskId, 'LAUNCH_TASK_ID')
  assert.equal(launch.scenario, expected.scenario, 'LAUNCH_SCENARIO')
  assert.ok(Number.isSafeInteger(launch.pid) && launch.pid > 0, 'LAUNCH_PID')
  assert.ok(typeof launch.start === 'string' && /^[1-9][0-9]*$/.test(launch.start), 'LAUNCH_START')
  assert.ok(typeof launch.windowId === 'string' && /^[1-9][0-9]{0,19}$/.test(launch.windowId), 'LAUNCH_WINDOW')
  return launch
}

export async function waitForLaunch({ launchPath, expected, signal, timeoutMs = 30000, pollMs = 25 }) {
  const deadline = Date.now() + timeoutMs
  while (true) {
    signal?.throwIfAborted()
    let text
    try { text = await readFile(launchPath, 'utf8') }
    catch (error) { if (error.code !== 'ENOENT') throw error }
    if (text !== undefined) {
      let parsed
      try { parsed = JSON.parse(text) } catch (error) {
        if (error instanceof SyntaxError && Date.now() < deadline) { await new Promise(r => setTimeout(r, pollMs)); continue }
        throw error
      }
      return validateLaunch(parsed, expected)
    }
    if (Date.now() >= deadline) throw new Error('LAUNCH_TIMEOUT')
    await new Promise(r => setTimeout(r, pollMs))
  }
}

export function resolvePatchFiles(side, root, env) {
  const patch = win32.join(root, 'plus/dev/cua-mcp.patch.yml')
  if (side === 'P') {
    assert.equal(env.DSH_CUA_PATCH, patch, 'DSH_CUA_PATCH_REQUIRED_FOR_P')
    return [patch]
  }
  assert.equal(env.DSH_CUA_PATCH, undefined, 'DSH_CUA_PATCH_FORBIDDEN_FOR_S')
  return []
}

export function checkConsentEnv(env) {
  assert.equal(env.DSH_CUA_CONSENT, 'elicit', 'CONSENT_ELICIT_REQUIRED')
  assert.ok(!('DSH_CUA_ALLOW_INPUT' in env), 'DSH_CUA_ALLOW_INPUT_FORBIDDEN')
  assert.ok(!('DSH_CUA_ALLOW_LOCKED' in env), 'DSH_CUA_ALLOW_LOCKED_FORBIDDEN')
}

export function resolveAsarScopeDir(root, env) {
  if (env.DSH_INSTALL_DIR && process.env.COMPUTERNAME !== 'DSH-CUA-WIN11') return win32.dirname(env.DSH_INSTALL_DIR)
  return win32.join(root, 'resources/app.asar/dsh/node_modules/@deepseek-ai')
}
