import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { helper, version } from './guard.mjs'

export const sha = path => createHash('sha256').update(readFileSync(path)).digest('hex')
export function run(exe, args, options = {}) {
  const r = spawnSync(exe, args, { windowsHide: true, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, ...options })
  if (r.error) throw r.error
  if (r.status !== 0) throw new Error(`${exe} exited ${r.status}: ${r.stderr} ${r.stdout}`)
  return r.stdout.trim()
}

// Only the installed Electron can resolve the actual packaged CLI and provider inside app.asar.
export function runtime(root) {
  const exe = join(root, 'DeepSeek Harness.exe')
  const script = [
    `const read = require('node:fs').readFileSync, path = require('node:path')`,
    `const dir = path.join(path.dirname(process.execPath), 'resources/app.asar/dsh/node_modules/@deepseek-ai')`,
    `const pkg = name => require(path.join(dir, name, 'package.json'))`,
    `const js = read(path.join(dir, 'dsh-cua-windows/lib/index.js'))`,
    `console.log(JSON.stringify({ electron: process.versions.electron, name: pkg('dsh').name, dsh: pkg('dsh').version,`,
    `  provider: pkg('dsh-cua-windows').version, js: require('node:crypto').createHash('sha256').update(js).digest('hex') }))`,
  ].join('\n')
  const stamp = JSON.parse(run(exe, ['-e', script], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 30000 }))
  assert.equal(stamp.name, '@deepseek-ai/dsh')
  assert.equal(stamp.dsh, version)
  assert.equal(stamp.provider, version)
  assert.ok(stamp.electron)
  return { ...stamp, exe: sha(join(root, helper)), electronExe: sha(exe), asar: sha(join(root, 'resources/app.asar')) }
}

export function emit(receipt) {
  const json = JSON.stringify(receipt).replace(/(Users[\\/]+)[^\\/"]+/gi, '$1<REDACTED>')
  const b64 = Buffer.from(json).toString('base64')
  for (const chunk of b64.match(/.{1,300}/g)) console.log('CUA:' + chunk)
}
