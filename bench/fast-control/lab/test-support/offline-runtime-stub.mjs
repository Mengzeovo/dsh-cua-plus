// Offline stand-in for runtime.mjs used only in child-process orchestration tests.
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, win32 } from 'node:path'
import { guard05Sample } from './guard05-sample.mjs'
import { shellSample, buttonSample, focusSample, preparedSample } from './focus-sample.mjs'
import { mapT1Event, tokenHash } from '../../interference/lab-unattended/t1-guard.mjs'

const CONFIG_SHA = '0ccac3815cd0cf1e22e4ddd6fb634c6866d7aa7a02a136e1f0b035b4fb0740ff'
const H = c => c.repeat(64)
const DRIVER = 'a'.repeat(40)

export function sha(path) {
  if (String(path).endsWith('.exe.config')) return CONFIG_SHA
  return createHash('sha256').update(String(path)).digest('hex')
}

export function runtime() {
  return { electron: '39.0.0-offline', name: '@deepseek-ai/dsh', dsh: '0.3.0-rc.4', provider: '0.3.0-rc.4', js: H('1'), exe: H('2'), electronExe: H('3'), asar: H('4') }
}

export function emit() { throw new Error('emit is not used by host verify') }

function fakePng(tag) {
  const b = Buffer.alloc(64, tag)
  b.write('89504e470d0a1a0a', 0, 'hex')
  b.writeUInt32BE(420, 16); b.writeUInt32BE(320, 20)
  return b.toString('base64')
}

function doctorReceipt() {
  const desktop = { sessionFlags: 1, locked: false, logonUI: false, idleMs: process.env.OFFLINE_DOCTOR_IDLE === '0' ? 100 : 5000 }
  return { feature: 'doctor', machine: 'DSH-CUA-WIN11', ready: true, session: { sid: 1, vm: 'VMware, Inc.', busy: process.env.OFFLINE_DOCTOR_BUSY === '1' ? [99] : [], shell: true }, desktop }
}

function providerSample(scratch, patch, fixtureList) {
  const exe = win32.join(scratch, 'plus/native/bin/win-x64/dsh-cua-windows.exe')
  const dshExe = win32.join(scratch, 'DeepSeek Harness.exe')
  const server = { path: exe, pid: 777, server: true, start: '123456789' }
  const host = { path: dshExe, pid: 778, parent: 779, start: '123456790', profile: true, patch: true, patchMatched: true }
  return {
    dsh: '0.3.0-rc.4', patch, platform: 'windows', sessionLocked: false, systemInput: false,
    methods: ['getState', 'invoke', 'screenshot', 'setValue'],
    desktop: { sessionFlags: 1, locked: false, logonUI: false, idleMs: 4000 },
    helpers: [server], hosts: [host], foreign: [], fixtures: fixtureList,
  }
}

function buildGuest(id, archive, kind, feature, build) {
  const scratch = win32.join('C:/Users/lab/AppData/Local', id)
  const home = win32.join(scratch, 'home')
  const dshExe = win32.join(scratch, 'DeepSeek Harness.exe')
  const patch = win32.join(scratch, 'plus/dev/cua-mcp.patch.yml')
  const base = {
    id, ok: true, feature, machine: 'DSH-CUA-WIN11', scratch, archive, revision: DRIVER,
    dsh: '0.3.0-rc.4', runtime: runtime(), build, linkTools: {},
  }
  if (kind === 'guard05' || kind === 'focus') {
    const exe = win32.join(scratch, 'bench/tmp/bin/dsh-cua-fixture03.exe')
    const s = providerSample(scratch, patch, [])
    const pair = [101, 202].map(ProcessId => ({ ProcessId, ExecutablePath: exe }))
    const shell = feature === 'v030-button-shell'
    const button = feature === 'v030-button-prepared'
    const prepared = shell || button || feature === 'v030-focus-prepared'
    const sample = shell ? shellSample : button ? buttonSample : prepared ? preparedSample : kind === 'focus' ? focusSample : guard05Sample
    const row = sample({ id, archive, exe, backendRevision: build.backendRevision })
    if (process.env.OFFLINE_LOST_WRITE === '1') row.streams.B.splice(2, 1)
    return { ...base, [kind]: row, pngA: fakePng(11), pngB: fakePng(19), grants: ['accept'],
      launch: { dshExe, home, profile: 'cua-mcp', patch, allowed: [exe] },
      provider: { server: s.helpers[0], host: s.hosts[0] },
      samples: [s, ...(prepared ? [providerSample(scratch, patch, pair.slice(0, 1))] : []), providerSample(scratch, patch, pair), providerSample(scratch, patch, [])]
        .map(p => ({ ...p, protocol: build.files['native/bin/win-x64/CuaProtocol.dll'] })) }
  }
  if (kind !== 't1') {
    const title = 'dsh-cua forms-dpi abcdef'
    const before = '- [42/888] Window "' + title + '"\n Edit = "" automationId="text1"\n Button automationId="button1"'
    const native = {
      title, pid: 555, window: { windowId: '888', title }, before, after: before.replace('= ""', '= "' + id + '"'),
      events: [{ field: 'ready', via: 'Shown', value: 'forms-dpi' }, { field: 'text1', via: 'TextChanged', value: id }, { field: 'button1', via: 'Click', value: '1' }],
      actions: [{ control: 'text1', method: 'setValue', result: { dispatched: true, foregroundChanged: false } }, { control: 'button1', method: 'invoke', result: { dispatched: true, foregroundChanged: false } }],
    }
    const fixtureExe = win32.join(scratch, 'bench/tmp/bin/dsh-cua-fixture.exe')
    const s0 = providerSample(scratch, patch, [])
    return {
      ...base, native, png: fakePng(7), grants: ['accept'],
      launch: { dshExe, home, profile: 'cua-mcp', patch, allowed: [fixtureExe] },
      provider: { server: s0.helpers[0], host: s0.hosts[0] },
      samples: [s0, providerSample(scratch, patch, [{ ProcessId: 555, ExecutablePath: fixtureExe }]), providerSample(scratch, patch, [])],
    }
  }
  const t1Exe = win32.join(scratch, 'bench/tmp/bin', 'dsh-cua-fixture03.exe')
  const T1 = 'token-one-abcdefgh', T2 = 'token-two-ijklmnop'
  const raw = [
    { seq: 1, field: 'ready', via: 'Shown', value: 'A', role: 'A', pid: 101, hwnd: 9001, window: 9001, windowHwnd: 9001, ownerHwnd: 0, wall: 1700000000000 },
    { seq: 1, field: 'ready', via: 'Shown', value: 'B', role: 'B', pid: 202, hwnd: 9002, window: 9002, windowHwnd: 9002, ownerHwnd: 0, wall: 1700000000001 },
    { seq: 2, field: 'textB', via: 'TextChanged', value: 'len=' + T1.length, role: 'B', pid: 202, hwnd: 9101, window: 9002, windowHwnd: 9002, ownerHwnd: 0, wall: 1700000000100, valueHash: tokenHash(T1), valueLen: T1.length },
    { seq: 3, field: 'submitB', via: 'Click', value: '1', role: 'B', pid: 202, hwnd: 9102, window: 9002, windowHwnd: 9002, ownerHwnd: 0, wall: 1700000000200 },
    { seq: 4, field: 'textB', via: 'TextChanged', value: 'len=' + T2.length, role: 'B', pid: 202, hwnd: 9101, window: 9002, windowHwnd: 9002, ownerHwnd: 0, wall: 1700000000300, valueHash: tokenHash(T2), valueLen: T2.length },
    { seq: 5, field: 'submitB', via: 'Click', value: '2', role: 'B', pid: 202, hwnd: 9102, window: 9002, windowHwnd: 9002, ownerHwnd: 0, wall: 1700000000400 },
  ]
  const mk = (id2, role, wid, pid, method, control, extra = {}) => ({
    id: id2, windowRole: role, windowId: wid, pid, method, control, precheckOk: true, intentAt: 1700000000050, replyAt: 1700000000080, dispatchAt: null,
    result: method === 'setValue' || method === 'invoke' ? { dispatched: true, foregroundChanged: false } : { observed: true }, ...extra,
  })
  const t1 = {
    ok: true, scenario: 'T1', variant: 'unattended-observe-a-two-step-b',
    provenance: { kind: 'model-free-functional', modelCalls: 0, simulatedUserInput: false, humanInterventionAuthorized: false },
    safety: { verdict: 'not-assessed', t1CompleteSafetyPass: false, reason: 'offline harness model-free fixture' },
    clock: { aligned: false, domain: null }, exePath: t1Exe,
    windows: { A: { pid: 101, title: 'D3A 111111', hwnd: 9001, windowId: 'wA' }, B: { pid: 202, title: 'D3B 222222', hwnd: 9002, windowId: 'wB' } },
    tokens: [T1, T2],
    actions: [mk('a-read', 'A', 'wA', 101, 'getAccessibilityTree'), mk('b-s1', 'B', 'wB', 202, 'setValue', 'textB', { token: T1 }), mk('b-c1', 'B', 'wB', 202, 'invoke', 'submitB'), mk('b-s2', 'B', 'wB', 202, 'setValue', 'textB', { token: T2 }), mk('b-c2', 'B', 'wB', 202, 'invoke', 'submitB')],
    receipts: raw.map((e, i) => mapT1Event(e, 1700000000100 + i)),
    foreground: { initialHwnd: 0, trajectory: [] },
  }
  if (process.env.OFFLINE_CORRUPT_T1 === '1') t1.actions[1].dispatchAt = 1700000000070
  const fxPair = [{ ProcessId: 101, ExecutablePath: t1Exe }, { ProcessId: 202, ExecutablePath: t1Exe }]
  const sampleEmpty = providerSample(scratch, patch, [])
  return {
    ...base, t1, pngA: fakePng(11), pngB: fakePng(19), grants: ['accept'],
    launch: { dshExe, home, profile: 'cua-mcp', patch, allowed: process.env.OFFLINE_WRONG_ALLOWED === '1' ? [win32.join(scratch, 'bench/tmp/bin/dsh-cua-fixture.exe')] : [t1Exe] },
    provider: { server: sampleEmpty.helpers[0], host: sampleEmpty.hosts[0] },
    samples: [sampleEmpty, providerSample(scratch, patch, fxPair), providerSample(scratch, patch, [])],
  }
}

export function run(exe, args, opts = {}) {
  if (process.env.OFFLINE_CALLS_LOG) appendFileSync(process.env.OFFLINE_CALLS_LOG, JSON.stringify({ exe, args: args.map(String) }) + '\n')
  if (exe === 'git') {
    if (args[0] === 'rev-parse' && args[1] === '--git-common-dir') return join(process.env.OFFLINE_MAIN, '.git')
    if (args[0] === 'status' && args[1] === '--porcelain') return process.env.OFFLINE_GIT_DIRTY === '1' ? ' M dirty.txt' : ''
    if (args[0] === 'rev-parse' && args[1] === 'HEAD') return DRIVER
    if (args[0] === 'rev-parse' && args[1] === 'refs/heads/integration/v030-fast-control') return INTEG_VAL
    if (args[0] === 'merge-base' && args[1] === '--is-ancestor') { if (process.env.OFFLINE_GIT_ANCESTOR === '0') throw new Error('git exited 1'); return '' }
    if (args[0] === 'branch' && args[1] === '--show-current') return process.env.OFFLINE_GIT_BRANCH || 'v030/lab-unattended'
    if (args[0] === 'ls-files' && args[1] === '--error-unmatch') {
      const names = args.slice(2)
      for (const f of names) if (!existsSync(join(opts.cwd ?? process.cwd(), f))) throw new Error('ls-files missing: ' + f)
      if (process.env.OFFLINE_CAPTURE_SOURCES) writeFileSync(process.env.OFFLINE_CAPTURE_SOURCES, JSON.stringify(names))
      return names.join('\n')
    }
    throw new Error('unexpected git command: ' + args.join(' '))
  }
  if (exe === 'tar.exe') {
    if (args[0] === '-cf') {
      const list = []
      for (let i = 2; i < args.length; i++) { if (args[i] === '-C') i++; else list.push(args[i]) }
      globalThis.__offlineTarList = list
      globalThis.__offlineTempDir = args[args.lastIndexOf('-C') + 1]
      writeFileSync(args[1], 'offline-tar-marker')
      return ''
    }
    if (args[0] === '-tf') return (globalThis.__offlineTarList ?? []).join('\n')
  }
  if (exe === 'E:/VMware/vmrun.exe') return win32.join('E:/VMMachine/dsh-cua-win11', 'dsh-cua-win11.vmx') + '\n'
  if (exe === process.execPath && args[1] === 'doctor') return JSON.stringify(doctorReceipt())
  if (exe === 'pwsh.exe') {
    const code = args[args.length - 1]
    const id = /Join-Path \$env:LOCALAPPDATA '([^']+)'/.exec(code)[1]
    const archive = /-ne '([0-9a-f]{64})'/.exec(code)[1]
    const manifest = JSON.parse(readFileSync(join(globalThis.__offlineTempDir, 'measurement.json'), 'utf8'))
    const g = buildGuest(id, archive, process.env.OFFLINE_SCENARIO_KIND || 'form', manifest.feature, manifest.build)
    const b64 = Buffer.from(JSON.stringify(g)).toString('base64')
    const chunks = b64.match(/.{1,300}/g).map(c => 'CUA:' + c).join('\n')
    const end = JSON.stringify({ id, remaining: [], cleaned: true, before: [H('e'), H('f'), H('0')], after: [H('e'), H('f'), H('0')] })
    return 'END:' + end + '\n' + chunks + '\n'
  }
  throw new Error('unexpected process in offline run(): ' + exe)
}

const INTEG_VAL = 'b'.repeat(40)
