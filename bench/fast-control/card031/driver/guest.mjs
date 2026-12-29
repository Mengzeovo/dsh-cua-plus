// Executed by a trusted isolated Desktop host only, never from the model's evaluator.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { win32 } from 'node:path'
import { sampleDesktopAsync } from '../../../harness/desktop.mjs'
import { checkInteractiveDoctor, helper } from '../../../rc4/host/guard.mjs'
import { DSH_VERSION as version } from '../lab/plan.mjs'
import { run } from '../../../rc4/host/runtime.mjs'
import { runCard } from './session.mjs'

const { join } = win32
const patchFile = root => join(root, 'plus/dev/cua-mcp.patch.yml')

export function checkGuest(root, { platform, execPath, env, argv }) {
  assert.ok(platform === 'win32' && env.COMPUTERNAME === 'DSH-CUA-WIN11' && env.DSH_CUA_ENV === 'vm')
  assert.ok(!('DSH_CUA_ALLOW_INPUT' in env) && !('DSH_CUA_ALLOW_LOCKED' in env))
  assert.equal(execPath, join(root, 'DeepSeek Harness.exe'))
  assert.equal(env.DSH_HOME, join(root, 'home'))
  assert.equal(env.DSH_CUA_HOME, env.DSH_HOME)
  const plus = env.DSH_CUA_PATCH !== undefined
  if (plus) assert.equal(env.DSH_CUA_PATCH, patchFile(root))
  const flags = ['--profile', 'cua-mcp', ...(plus ? ['--patch', patchFile(root)] : [])]
  assert.deepEqual(argv.slice(-flags.length), flags)
  assert.ok(!argv.slice(0, -flags.length).some(arg => /^--(?:profile|patch)(?:=|$)/i.test(arg)))
  return plus ? 'P' : 'S'
}

// The same archived source, executable, ASAR and target are required on both arms.
export function guestFiles(root, side, read) {
  const plus = side === 'P'
  const packages = join(root, 'resources/app.asar/dsh/node_modules/@deepseek-ai')
  for (const pkg of ['dsh', 'dsh-cua', 'dsh-cua-windows']) {
    const manifest = JSON.parse(read(join(packages, pkg, 'package.json')))
    assert.equal(manifest.name, '@deepseek-ai/' + pkg)
    assert.equal(manifest.version, version)
  }
  const sha = path => createHash('sha256').update(read(path)).digest('hex')
  const exe = join(root, plus ? 'plus/native/bin/win-x64/dsh-cua-windows.exe' : helper)
  const js = plus ? join(root, 'plus/lib/windows.js') : join(packages, 'dsh-cua-windows/lib/index.js')
  return { dsh: version, files: { archive: sha(join(root, 'source.tar')), target: sha(join(root, 'Card031.exe')),
    electronExe: sha(join(root, 'DeepSeek Harness.exe')), asar: sha(join(root, 'resources/app.asar')),
    exe: sha(exe), js: sha(js), protocol: sha(join(win32.dirname(exe), 'CuaProtocol.dll')),
    patch: plus ? sha(patchFile(root)) : null } }
}

// Prepare once before starting a fresh fixture. The caller supplies an independently
// reviewed build/transfer manifest, a doctor receipt and, later, the launch identity.
export function prepareGuest(input) {
  const { pins, doctor } = structuredClone(input)
  const { root } = pins
  assert.ok(process.versions.electron && root === win32.resolve(import.meta.dirname, '../../../..'), 'WRONG_GUEST')
  checkInteractiveDoctor(doctor)
  const side = checkGuest(root, process)
  assert.equal(side, pins.side)
  assert.equal(realpathSync(root), root)
  const original = createRequire(import.meta.url)('original-fs')
  const measure = () => guestFiles(root, side, path => path.endsWith('app.asar') ? original.readFileSync(path) : readFileSync(path))
  const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'))
  const measured = measure()
  assert.deepEqual(measured.files, pins.files)
  assert.equal(manifest.archive, measured.files.archive)
  assert.equal(manifest.revision, pins.revision)
  const events = join(root, 'events.jsonl')
  const delaySignal = events + '.start'
  assert.ok(!original.existsSync(events) && !original.existsSync(delaySignal))
  let used = false
  return async ({ ctx, agent, signal, launch }) => {
    assert.ok(!used, 'TASK_REPLAY')
    used = true
    const { taskId, scenario, pid, start, windowId } = launch
    assert.ok(/^[a-zA-Z0-9_-]{1,64}$/.test(taskId) && win32.basename(root) === 'card031-' + taskId)
    assert.ok(['clear', 'delayed'].includes(scenario) && Number.isSafeInteger(pid) && pid > 0)
    assert.match(start, /^[1-9][0-9]*$/)
    assert.match(windowId, /^[1-9][0-9]{0,19}$/)
    const probe = close => JSON.parse(run('powershell.exe', ['-NoProfile', '-NonInteractive', '-File',
      join(import.meta.dirname, 'probe.ps1'), '-Root', root, '-HostPid', String(process.pid),
      '-Sid', String(doctor.session.sid), '-TaskId', taskId, '-Scenario', scenario, '-CardPid', String(pid),
      '-Started', start, '-Window', windowId, ...(close ? ['-Close'] : [])], { timeout: 30000 }))
    const desktop = () => sampleDesktopAsync(run)
    return runCard({ ctx, agent, signal, pins, doctor, launch, measurement: 'zero-model', probe: {
      desktop,
      // Only the trusted controller creates this empty, one-shot clock edge in the fresh task root.
      startDelay() { original.writeFileSync(delaySignal, '', { flag: 'wx' }) },
      observe() {
        assert.equal(checkGuest(root, process), side)
        const live = probe(false)
        return { ...live, ...(live.card ? measured : measure()), root, side, revision: manifest.revision,
          home: process.env.DSH_HOME, patch: process.env.DSH_CUA_PATCH ?? null }
      },
      close: () => probe(true),
      read() {
        assert.equal(realpathSync(events), events)
        return new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(events))
      },
    } })
  }
}
