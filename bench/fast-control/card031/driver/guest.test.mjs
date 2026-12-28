import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { win32 } from 'node:path'
import test from 'node:test'
import { checkGuest, guestFiles, prepareGuest } from './guest.mjs'

const root = 'C:\\Lab\\card031-ea123'
const home = win32.join(root, 'home')
const exe = win32.join(root, 'DeepSeek Harness.exe')
const patch = win32.join(root, 'plus/dev/cua-mcp.patch.yml')
const env = { COMPUTERNAME: 'DSH-CUA-WIN11', DSH_CUA_ENV: 'vm', DSH_HOME: home, DSH_CUA_HOME: home }
const args = ['--profile', 'cua-mcp']
const host = { platform: 'win32', execPath: exe, argv: [exe, 'cli', ...args], env }

test('the guest entry cannot be armed by an ordinary Node test or daily installation', () => {
  assert.throws(() => prepareGuest({ pins: { root }, doctor: {} }), /WRONG_GUEST/)
})

test('only the measured isolated host is eligible, with no input override or cross-arm patch', () => {
  const plus = { ...host, argv: [...host.argv, '--patch', patch], env: { ...env, DSH_CUA_PATCH: patch } }
  assert.equal(checkGuest(root, host), 'S')
  assert.equal(checkGuest(root, plus), 'P')
  for (const wrong of [
    { execPath: 'C:\\Daily\\DeepSeek Harness.exe' }, { argv: plus.argv },
    { env: { ...env, COMPUTERNAME: 'DAILY' } }, { env: { ...env, DSH_CUA_ALLOW_INPUT: '1' } },
    { env: { ...env, DSH_HOME: 'C:\\Daily' } }, { argv: [exe, 'cli', '--patch', patch, ...args] },
  ]) assert.throws(() => checkGuest(root, { ...host, ...wrong }))
})

test('read the actual 0.4.0-rc.1 host and arm files, never mirror expected fingerprints into a sample', () => {
  const digest = s => createHash('sha256').update(s).digest('hex')
  const bytes = p => Buffer.from(p.endsWith('package.json') ? JSON.stringify({
    name: '@deepseek-ai/' + win32.basename(win32.dirname(p)), version: '0.4.0-rc.1',
  }) : p)
  const stock = guestFiles(root, 'S', bytes), plus = guestFiles(root, 'P', bytes)
  assert.equal(plus.dsh, '0.4.0-rc.1')
  assert.throws(() => guestFiles(root, 'S', p => p.endsWith('package.json')
    ? Buffer.from(bytes(p).toString().replace('0.4.0-rc.1', '0.3.0-rc.4')) : bytes(p)))
  assert.equal(stock.files.patch, null)
  assert.equal(plus.files.patch, digest(patch))
  assert.equal(stock.files.target, digest(win32.join(root, 'Card031.exe')))
  assert.equal(plus.files.target, stock.files.target)
  assert.equal(plus.files.asar, stock.files.asar)
  assert.equal(stock.files.js, digest(win32.join(root, 'resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-cua-windows/lib/index.js')))
  assert.equal(plus.files.js, digest(win32.join(root, 'plus/lib/windows.js')))
  assert.notEqual(plus.files.exe, stock.files.exe)
  assert.notEqual(plus.files.protocol, stock.files.protocol)
  assert.throws(() => guestFiles(root, 'S', p => p.endsWith('package.json')
    ? Buffer.from('{"name":"wrong","version":"0.4.0-rc.1"}') : bytes(p)))
  assert.throws(() => guestFiles(root, 'P', p => p.endsWith('dsh-cua\\package.json') ? Buffer.from('{}') : bytes(p)))
})
