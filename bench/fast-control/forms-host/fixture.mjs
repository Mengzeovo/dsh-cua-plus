import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const electron = process.env.DSH_NODE_EXECUTABLE || process.env.DSH_ELECTRON_EXECUTABLE
export const skipHost = electron && process.env.DSH_INSTALL_DIR ? false : 'DSH installation anchors unavailable'

// One isolated rc.4 runtime per batch. Startup and process transport are outside each timed call.
export function runHost(mode, cases, options = {}) {
  assert.ok(['ptc', 'dedicated'].includes(mode))
  assert.ok(!skipHost, skipHost || undefined)
  const run = spawnSync(electron, ['--expose-internals', fileURLToPath(new URL('trials.mjs', import.meta.url)), mode], {
    windowsHide: true, timeout: Math.max(30000, cases.length * 5000), encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
    input: JSON.stringify({ cases, options }), env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  })
  assert.equal(run.status, 0, [run.error, run.stderr].join('\n'))
  const samples = JSON.parse(run.stdout)
  assert.equal(samples.length, cases.length)
  return samples
}
