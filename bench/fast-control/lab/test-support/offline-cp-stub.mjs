// Hard-fail if verify.mjs orchestration ever tries to spawn a real child process in offline tests.
import assert from 'node:assert/strict'
const forbid = name => () => { assert.fail('offline test attempted real child_process.' + name) }
export const spawn = forbid('spawn')
export const spawnSync = forbid('spawnSync')
export const exec = forbid('exec')
export const execSync = forbid('execSync')
export const execFile = forbid('execFile')
export const execFileSync = forbid('execFileSync')
export default { spawn, spawnSync, exec, execSync, execFile, execFileSync }
