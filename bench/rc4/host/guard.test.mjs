import assert from 'node:assert/strict'
import test from 'node:test'
import { checkDoctor, checkProvider } from './guard.mjs'

const doctor = { feature: 'doctor', machine: 'DSH-CUA-WIN11', ready: true,
  session: { sid: 1, vm: 'VMware, Inc.', busy: [], shell: true },
  desktop: { sessionFlags: 1, locked: false, logonUI: false, idleMs: 2000 } }
const path = 'C:/isolated/rc4/dsh-cua-windows.exe'
const server = { pid: 7, path, server: true, start: '12345' }
const provider = { dsh: '0.3.0-rc.4', patch: null, platform: 'windows', systemInput: false, sessionLocked: false,
  methods: ['getState', 'invoke', 'screenshot', 'setValue'], helpers: [server], desktop: doctor.desktop }
test('doctor alone never proves a provider; valid preconditions allow further checks', () => {
  checkDoctor(doctor)
  assert.throws(() => checkProvider(doctor, path))
  assert.deepEqual(checkProvider(provider, path), server)
})
for (const [name, change] of Object.entries({
  busy: { session: { ...doctor.session, busy: [5] } }, shell: { session: { ...doctor.session, shell: false } },
  locked: { desktop: { ...doctor.desktop, locked: true } }, unknown: { desktop: { ...doctor.desktop, locked: null } },
  active: { desktop: { ...doctor.desktop, idleMs: 1999 } }, flags: { desktop: { ...doctor.desktop, sessionFlags: -1 } },
})) test('doctor rejects ' + name, () => assert.throws(() => checkDoctor({ ...doctor, ...change })))
for (const [name, change] of Object.entries({
  rc2: { dsh: '0.3.0-rc.2' }, resource: { dsh: '0.3.0.0' }, patch: { patch: 'plus.yml' },
  wrongPath: { helpers: [{ ...server, path: 'C:/old/dsh-cua-windows.exe' }] },
  ambiguous: { helpers: [server, { ...server, pid: 8 }] }, missing: { helpers: [] },
  locked: { sessionLocked: true }, unknown: { sessionLocked: null }, systemInput: { systemInput: true },
  stale: { desktop: { ...doctor.desktop, sessionFlags: 0 } },
})) test('provider rejects ' + name, () => assert.throws(() => checkProvider({ ...provider, ...change }, path)))

test('a Plus server must match its own patch and native image; never fall back to builtin', () => {
  const patch = 'C:/isolated/plus/dev/cua-mcp.patch.yml'
  const plus = { ...provider, patch }
  assert.deepEqual(checkProvider(plus, path, patch), server)
  assert.throws(() => checkProvider(plus, path))
  assert.throws(() => checkProvider(provider, path, patch))
  assert.throws(() => checkProvider(plus, path, 'another.patch.yml'))
  assert.throws(() => checkProvider(plus, 'builtin.exe', patch))
})

import { checkNative } from './guard.mjs'
const id = 'rc4-abcdef01-2345'
const proof = { title: 'dsh-cua forms-dpi abcdef', before: '- [1] Window "dsh-cua forms-dpi abcdef"\n Edit = "" automationId="text1"\n Button automationId="button1"',
  events: [{ field: 'ready', via: 'Shown', value: 'forms-dpi' }, { field: 'text1', via: 'TextChanged', value: id }, { field: 'button1', via: 'Click', value: '1' }] }
proof.after = proof.before.replace('= ""', `= "${id}"`)
test('only the same window, the correct field and exactly one confirmation count', () => {
  checkNative(proof, id)
  assert.throws(() => checkNative({ ...proof, events: [...proof.events, proof.events[2]] }, id))
  assert.throws(() => checkNative({ ...proof, after: proof.after.replace('[1]', '[2]') }, id))
  assert.throws(() => checkNative({ ...proof, after: proof.after.replace('text1', 'text2') }, id))
  assert.throws(() => checkNative({ ...proof, events: proof.events.slice(0, 2) }, id))
})

import { offlineEnv } from './plus.mjs'
import { join } from 'node:path'
test('temporary link uses only a fresh, offline home and store', () => {
  const home = join('X:', 'isolated', 'home')
  const env = offlineEnv(home)
  assert.equal(env.HOME, home)
  assert.equal(env.USERPROFILE, home)
  assert.equal(env.PNPM_CONFIG_OFFLINE, 'true')
  assert.equal(env.PNPM_CONFIG_UPDATE_NOTIFIER, 'false')
  assert.equal(env.PNPM_CONFIG_IGNORE_SCRIPTS, 'true')
  assert.equal(env.PNPM_CONFIG_STORE_DIR, join(home, 'store'))
  assert.equal(env.PNPM_CONFIG_CACHE_DIR, join(home, 'cache'))
})
