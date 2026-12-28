// Offline: use the real guest probes and focus gate, never launch PowerShell or a fixture.
import assert from 'node:assert/strict'
import cp from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { createInterface } from 'node:readline'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { sampleProvider, processes } from '../../rc4/host/guest-probes.mjs'
import { scenario } from '../../rc4/host/scenarios.mjs'
import { checkFocusPrefix } from './focus-verdict.mjs'
import { shellSample } from './test-support/focus-sample.mjs'

const mode = scenario('v030-button-shell')
const inventory = { helpers: [], hosts: [], fixtures: [], foreign: [123] }
function mockProbes(t, onProbe) {
  const calls = []
  function probe(exe, args, opts, done) {
    assert.equal(exe, 'powershell.exe')
    assert.deepEqual(args.slice(0, 3), ['-NoProfile', '-NonInteractive', '-Command'])
    assert.ok(opts.windowsHide && opts.timeout === 30000 && opts.encoding === 'utf8')
    const kind = args[3].includes('Win32_Process') ? 'process' : 'desktop'
    if (kind === 'process') assert.equal(opts.maxBuffer, 16 * 1024 * 1024)
    else assert.match(args[3], /WTSQuerySessionInformationW.*GetLastInputInfo/)
    calls.push([kind, !!done])
    const result = onProbe(kind) ?? (kind === 'process' ? JSON.stringify(inventory) : '1|False|True|3000|0')
    if (done) return setImmediate(() => result instanceof Error ? done(result) : done(null, result, ''))
    if (result instanceof Error) return { error: result }
    return { status: 0, stdout: result }
  }
  t.mock.method(cp, 'spawnSync', probe)
  t.mock.method(cp, 'execFile', probe)
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports() })
  syncBuiltinESMExports()
  return calls
}

test('shell recheck drains both fixture pipes during each probe, before the next gate', async t => {
  const id = 'rc4-00000000-0001', now = 5000
  const { request, streams } = shellSample({ id, now })
  // Last visible pulses and pending batch relative to issuedAt in rc4-a73711c4-0f64.
  const pending = { A: [-963, -739, -518, -313, -91, 132, 356, 577, 800],
    B: [-931, -708, -486, -281, -59, 164, 388, 577, 800] }
  const pipes = {}
  for (const role of ['A', 'B']) {
    const rows = streams[role]
    rows.length = role === 'A' ? 4 : 2
    for (const row of rows) row.wall = now - (role === 'A' ? 1185 : 1154)
    const input = pipes[role] = new PassThrough()
    createInterface({ input }).on('line', line => rows.push(JSON.parse(line)))
    t.after(() => input.end())
  }
  const gate = at => checkFocusPrefix(id, request.windows, streams, 0, now + at, request.baseline, false, true, true)
  gate(0)
  assert.throws(() => gate(1000), /witness monitor stale/)
  const calls = mockProbes(t, kind => {
    if (kind === 'desktop') assert.deepEqual([streams.A.length, streams.B.length], [9, 7], 'first probe must finish before desktop')
    // A queued line cannot be read inside a synchronous subprocess call.
    setImmediate(() => {
      for (const role of ['A', 'B']) {
        const rows = streams[role]
        const batch = kind === 'process' ? pending[role].slice(0, 5) : pending[role].slice(5)
        for (const offset of batch) {
          const prev = rows.at(-1)
          pipes[role].write(JSON.stringify({ ...prev, seq: prev.seq + 1, wall: now + offset, tick: prev.tick + 219 }) + '\n')
        }
      }
    })
  })
  const { live, desktop } = await sampleProvider(mode)
  gate(1000)
  assert.deepEqual(calls, [['process', true], ['desktop', true]])
  assert.deepEqual(live, inventory) // foreign processes must still reach the caller
  assert.equal(desktop.idleMs, 3000)
  assert.deepEqual([streams.A.length, streams.B.length], [13, 11])
  assert.throws(() => gate(2300), /witness monitor stale/) // exactly 1500 ms
  streams.B[3].foregroundHwnd++
  assert.throws(() => gate(1000), /shell changed during B observation/)
})

test('rechecks reject failed probes, invalid JSON, locked or busy desktops without retry', async t => {
  let bad
  const calls = mockProbes(t, kind => bad[kind])
  for (const [input, reason, count] of [
    [{ process: new Error('probe timeout') }, /probe timeout/, 1],
    [{ process: 'not JSON' }, SyntaxError, 1],
    [{ desktop: new Error('probe failed') }, /probe failed/, 2],
    [{ desktop: '1|unknown|True|5000|0' }, /invalid desktop/, 2],
    [{ desktop: '0|True|True|5000|0' }, /locked or unknown/, 2],
    [{ desktop: '1|False|True|1999|0' }, /active or idle unknown/, 2],
  ]) {
    bad = input
    calls.length = 0
    await assert.rejects(sampleProvider(mode), reason)
    assert.equal(calls.length, count)
  }
})

test('session matching and prepared-window probes stay synchronous and uncached', async t => {
  const calls = mockProbes(t, () => {})
  assert.deepEqual(processes().fixtures, [])
  for (let i = 0; i < 2; i++) await sampleProvider(scenario('v030-button-prepared'))
  assert.deepEqual(calls, [['process', false], ['process', false], ['desktop', false], ['process', false], ['desktop', false]])
})
