import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough, Writable } from 'node:stream'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, win32 } from 'node:path'
import test from 'node:test'
import { defaultSampleCardProcesses, defaultVerifyNoRemainingProcesses, runGuestTask } from './guest-task.mjs'
import { DSH_ASAR_SHA256 } from './plan.mjs'

const hex = n => String(n).repeat(64).slice(0, 64)
const shaFor = c => hex(c)

function makeFiles(side, root) {
  return { archive: shaFor('1'), target: shaFor('2'), electronExe: shaFor('3'), asar: DSH_ASAR_SHA256,
    exe: side === 'S' ? shaFor('4') : shaFor('7'), js: side === 'S' ? shaFor('5') : shaFor('8'),
    protocol: shaFor('6'), patch: side === 'P' ? shaFor('9') : null }
}

const question = 'Allow computer use to launch if needed, read, capture, and control Card031?'
const goodElicit = () => ({ mode: 'form', message: question + '\n\nOnce allowed, the agent can view and operate this app for this session.',
  requestedSchema: { type: 'object', properties: { decision: { type: 'string', title: 'Decision', enum: ['Allow for this session', 'Deny'] } }, required: ['decision'] } })

function fakeChild(pid) {
  const c = new EventEmitter()
  c.pid = pid
  c.killCalls = 0
  c.stdout = new PassThrough()
  c.stderr = new PassThrough()
  c.stdinLines = []
  let buf = ''
  c.stdin = new Writable({ write(chunk, enc, cb) {
    buf += chunk.toString()
    const parts = buf.split('\n'); buf = parts.pop()
    for (const p of parts) if (p.trim()) c.stdinLines.push(JSON.parse(p))
    cb()
  } })
  c.stdin.on('finish', () => { c.stdinEnded = true })
  c.kill = () => { c.killCalls++; throw new Error('MUST_NEVER_KILL') }
  c.exitNow = code => {
    if (c.exited) return
    c.exited = true
    c.stdout.end(); c.stderr.end(); c.stdin.end()
    queueMicrotask(() => { c.emit('exit', code, null); c.emit('close', code, null) })
  }
  return c
}

function setup(options = {}) {
  const base = mkdtempSync(join(tmpdir(), 'c031-gt-'))
  const batchId = options.batchId ?? 'batch-031'
  const scenario = options.scenario ?? 'clear'
  const side = options.side ?? 'S'
  const taskId = options.taskId ?? ('c031-' + batchId + '-1')
  const root = win32.join(base, 'card031-' + taskId)
  mkdirSync(root, { recursive: true })
  const doctor = { machine: 'DSH-CUA-WIN11', feature: 'doctor', ready: true,
    desktop: { sessionFlags: 1, locked: false, logonUI: false, idleMs: 2100 },
    session: { vm: 'VMware', sid: 7, shell: true, busy: [] } }
  const expectedFiles = { archive: shaFor('1'), target: shaFor('2'), electronExe: shaFor('3'), asar: DSH_ASAR_SHA256 }
  const input = { taskId, side, scenario, batchId, revision: 'a'.repeat(40), root, doctor, expectedFiles,
    signalTimeoutMs: 45000, hostEntryRel: 'bench/fast-control/card031/host/entry.mjs' }
  writeFileSync(win32.join(root, 'lab-input.json'), JSON.stringify(input))

  const spawnLog = [], children = [], receivedByHost = [], elicitResults = []
  const extraTimers = []
  let host = null, card = null, hostPid = 5001
  const realSleep = ms => new Promise(r => setTimeout(r, ms))
  let liveFixtureRows = []

  const spawnMock = (exe, args, opts) => {
    spawnLog.push({ exe, args, env: { ...opts.env } })
    if (args.includes('plugin')) {
      const c = fakeChild(4001)
      children.push(c)
      queueMicrotask(() => {
        if (options.installExit) c.stderr.write('private-install-detail')
        c.exitNow(options.installExit ?? 0)
      })
      return c
    }
    if (args.includes('--profile') && args.includes('cua-mcp')) {
      const c = fakeChild(hostPid)
      host = c; children.push(c)
      const hostCfg = JSON.parse(readFileSync(win32.join(opts.env.CARD031_LAB_CONFIG), 'utf8'))
      assert.equal(hostCfg.signalTimeoutMs, 45000)
      assert.equal('launch' in hostCfg, false)
      assert.equal(hostCfg.pins.batchId, batchId)
      assert.equal(hostCfg.pins.side, side)
      assert.equal('DSH_CUA_PATCH' in opts.env, side === 'P')
      assert.equal(opts.env.DSH_CUA_CONSENT, 'elicit')
      assert.equal(opts.env.PNPM_CONFIG_OFFLINE, 'true')
      assert.equal(opts.env.USERPROFILE, win32.join(opts.cwd, 'home'))
      let launched = false
      const sendHost = m => { if (!c.exited) c.stdout.write(JSON.stringify(m) + '\n') }
      c.on('stdinMessage', () => {})
      // Parse messages sent to host via c.stdinLines watcher
      const handleIncoming = () => {
        while (c._handled < c.stdinLines.length) {
          const msg = c.stdinLines[c._handled++]
          receivedByHost.push(msg)
          if (msg.method === 'initialize') {
            assert.ok(msg.params.capabilities.elicitation.form !== undefined, 'form capability required')
            sendHost({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'fake' } } })
          } else if (msg.id !== undefined && msg.result) {
            elicitResults.push(msg.result)
            if (options.onElicitResult) options.onElicitResult(msg.result)
          }
        }
      }
      c._handled = 0
      const timer = setInterval(handleIncoming, 3)
      let launchTimer = null
      c.once('close', () => { clearInterval(timer); if (launchTimer) clearInterval(launchTimer) })
      launchTimer = setInterval(async () => {
        const lp = win32.join(opts.cwd, 'host-launch.json')
        if (!launched && existsSync(lp)) {
          launched = true
          clearInterval(launchTimer)
          const launch = JSON.parse(readFileSync(lp, 'utf8')).launch
          if (options.elicitMode === 'bad-app' || options.elicitMode === 'replay') {
            sendHost({ jsonrpc: '2.0', id: 'e1', method: 'elicitation/create',
              params: options.elicitMode === 'bad-app' ? { ...goodElicit(), message: 'Allow computer use to launch if needed, read, capture, and control Other?' } : goodElicit() })
            if (options.elicitMode === 'replay') setTimeout(() => sendHost({ jsonrpc: '2.0', id: 'e2', method: 'elicitation/create', params: goodElicit() }), 15)
            const expectedReplies = options.elicitMode === 'replay' ? 2 : 1
            const waiter = setInterval(() => {
              if (c.exited || elicitResults.length >= expectedReplies) { clearInterval(waiter); finishRun(false, 'binding') }
            }, 5)
            c.once('close', () => clearInterval(waiter))
            setTimeout(() => { clearInterval(waiter); finishRun(false, 'binding') }, 150)
            return
          }
          if (options.outerTimeout) {
            // Run longer than simulated outer deadline (sleep mocked for >=10000ms -> 10ms) and finish late with verified:true
            setTimeout(() => finishRun(true, null, { delayCardClose: true }), 40)
            return
          }
          sendHost({ jsonrpc: '2.0', id: 'e-ok', method: 'elicitation/create', params: goodElicit() })
          const okWaiter = setInterval(() => {
            if (c.exited || elicitResults.length >= 1) { clearInterval(okWaiter); finishRun(true, null) }
          }, 5)
          c.once('close', () => clearInterval(okWaiter))
          setTimeout(() => { clearInterval(okWaiter); finishRun(false, 'no-elicit-answer') }, 300)
        }
      }, 5)
      function finishRun(verified, reason, extra = {}) {
        if (c.exited) return
        const report = { side, revision: input.revision, taskId, scenario, verified, reason,
          receiptAt: 10, calls: [], samples: [], observations: [], events: [], cleanup: { verified: verified && options.cleanupReportOk !== false, at: 12 },
          elapsedMs: 13 }
        writeFileSync(win32.join(opts.cwd, 'events.jsonl'), '{}\n')
        if (options.staleEvents) writeFileSync(win32.join(opts.cwd, 'events.jsonl'), 'pre-existing')
        if (card && !extra.delayCardClose) { card.exitNow(0); } else if (card) { card.exitNow(0) }
        const resultPath = win32.join(opts.cwd, 'host-result.json')
        writeFileSync(resultPath + '.tmp', JSON.stringify({ ok: verified, report, error: null, batchId, hostClock: {} }))
        writeFileSync(resultPath, readFileSync(resultPath + '.tmp'))
        c.stderr.write('CARD031_HOST ' + JSON.stringify({ type: 'done', ok: verified }) + '\n')
        setTimeout(() => { clearInterval(timer); c.exitNow(verified ? 0 : 1) }, 5)
      }
      // Emit ready after tiny delay (or only file if readyChannel==='file')
      setTimeout(() => {
        const info = { type: 'ready', pid: c.pid, side, taskId, batchId }
        if (options.readyChannel !== 'file') c.stderr.write('CARD031_HOST ' + JSON.stringify(info) + '\n')
        if (options.readyChannel !== 'stderr') writeFileSync(win32.join(opts.cwd, 'host-ready.json'), JSON.stringify(info))
      }, 5)
      return c
    }
    if (exe.endsWith('Card031.exe')) {
      const c = fakeChild(8801); card = c; children.push(c)
      if (options.spawnDenied) {
        c.pid = undefined
        queueMicrotask(() => {
          c.emit('error', Object.assign(new Error('test-only private detail'), { code: 'EACCES' }))
          c.exitNow(1); host.exitNow(2)
        })
        return c
      }
      liveFixtureRows = [{ pid: c.pid, path: exe, start: '640000000001', sessionId: 7, title: 'Card031-' + taskId }]
      queueMicrotask(() => c.emit('spawn'))
      c.once('exit', () => { liveFixtureRows = [] })
      return c
    }
    throw new Error('Unexpected spawn ' + exe + ' ' + args.join(' '))
  }

  const overrides = {
    env: { COMPUTERNAME: 'DSH-CUA-WIN11', DSH_CUA_ENV: 'vm', DSH_CUA_CONSENT: 'elicit', DSH_CUA_ALLOW_INPUT: 'SHOULD_BE_STRIPPED' },
    spawn: spawnMock,
    computeFiles: options.computeFiles ?? (({ side: s }) => ({ dsh: '0.4.0-rc.1', files: makeFiles(s, root) })),
    sampleCardProcesses: options.sampleCardProcesses ?? (() => [...liveFixtureRows]),
    measureWindow: options.measureWindow ?? (({ cardPid, cardExe }) => ({ pid: cardPid, path: cardExe, title: 'Card031-' + taskId, start: '640000000001', windowId: '778899', sessionId: 7 })),
    verifyNoRemainingProcesses: options.verifyNoRemainingProcesses ?? (() => ({ verified: true, remaining: [] })),
    cleanupGraceMs: 30, finalEofGraceMs: 20, preLaunchAbortGraceMs: 40,
    ...(options.outerTimeout ? { setTimeout: (fn, ms, ...rest) => { const t = setTimeout(fn, ms >= 10000 ? 8 : ms, ...rest); extraTimers.push(t); return t } } : {}),
  }
  return { base, root, input, overrides, spawnLog, children, receivedByHost, elicitResults,
    cleanup: () => { for (const t of extraTimers) clearTimeout(t); for (const c of children) if (!c.exited) c.exitNow(0); rmSync(base, { recursive: true, force: true }) } }
}

test('success S and P (stderr or file ready): true MCP handshake + strict elicit + independent target + monotonic timings', async t => {
  for (const [side, readyChannel] of [['S', 'stderr'], ['P', 'file']]) {
    await t.test('side ' + side + ' ready ' + readyChannel, async () => {
      const s = setup({ side, scenario: side === 'P' ? 'delayed' : 'clear', readyChannel, taskId: 'c031-ok' + side + '-' + readyChannel })
      try {
        const r = await runGuestTask(s.input, s.overrides)
        assert.equal(r.ok, true, JSON.stringify(r.errors))
        assert.equal(r.outerTimedOut, false)
        assert.equal(r.readyReceived, true)
        assert.equal(r.launchWritten, true)
        assert.equal(r.pins.batchId, s.input.batchId)
        assert.equal(r.elicitAudit.length, 1)
        assert.equal(r.elicitAudit[0].allowed, true)
        assert.equal(r.elicitAudit[0].choice, 'Allow for this session')
        assert.equal(s.elicitResults[0].action, 'accept')
        assert.equal(s.receivedByHost.some(m => m.method === 'tools/call'), false, 'outer must never send tools/call')
        const hostSpawn = s.spawnLog.find(x => x.args.includes('--expose-internals') && x.args[1].endsWith('entry.mjs'))
        const entryAbs = win32.join(s.root, ...s.input.hostEntryRel.split('/'))
        assert.deepEqual(hostSpawn.args, ['--expose-internals', entryAbs, '--profile', 'cua-mcp', ...(side === 'P' ? ['--patch', win32.join(s.root, 'plus/dev/cua-mcp.patch.yml')] : [])])
        assert.equal(hostSpawn.env.DSH_INSTALL_ROOT, s.root)
        assert.equal(hostSpawn.env.DSH_INSTALL_DIR, win32.join(s.root, 'resources/app.asar/dsh/node_modules/@deepseek-ai/dsh'))
        assert.equal(hostSpawn.env.DSH_CUA_ALLOW_INPUT, undefined)
        if (side === 'P') {
          assert.equal(hostSpawn.env.DSH_CUA_PATCH, win32.join(s.root, 'plus/dev/cua-mcp.patch.yml'))
          const plugIdx = s.spawnLog.findIndex(x => x.args.includes('plugin'))
          const hostIdx = s.spawnLog.indexOf(hostSpawn)
          assert.ok(plugIdx !== -1 && plugIdx < hostIdx, 'P plugin link install before host spawn')
          const install = s.spawnLog[plugIdx]
          assert.equal(install.exe, win32.join(s.root, 'DeepSeek Harness.exe'))
          assert.deepEqual(install.args, ['--expose-internals',
            win32.join(s.root, 'resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js'),
            'plugin', '--profile', 'cua-mcp', 'add', 'link:' + win32.join(s.root, 'plus').replaceAll('\\', '/')])
          assert.equal(install.env.DSH_HOME, win32.join(s.root, 'home'))
          assert.equal(install.env.PNPM_CONFIG_OFFLINE, 'true')
          assert.equal(install.env.PNPM_CONFIG_IGNORE_SCRIPTS, 'true')
        } else assert.ok(!s.spawnLog.some(c => c.args.includes('plugin')))
        for (const k of ['hostSpawnToReadyMs', 'readyToCardSpawnMs', 'launchWrittenToHostCloseMs', 'guestCleanupCheckMs']) {
          assert.equal(typeof r.timings.durations[k], 'number', k + ' missing')
          assert.ok(r.timings.durations[k] >= 0)
        }
        assert.equal(r.childReported.clock.includes('never subtracted'), true)
        assert.equal(r.cleanup.verified, true)
        assert.ok(existsSync(win32.join(s.root, 'lab-receipt.json')))
      } finally { s.cleanup() }
    })
  }
})

test('Plus install failure stops before host or target launch and keeps no installer output', async () => {
  const s = setup({ side: 'P', installExit: 1 })
  try {
    const r = await runGuestTask(s.input, s.overrides)
    assert.equal(r.ok, false)
    assert.deepEqual(s.spawnLog.map(c => c.args[2]), ['plugin'])
    assert.equal(r.readyReceived, false)
    assert.equal(r.launchWritten, false)
    assert.equal(r.timings.marks.pluginInstalled, undefined)
    assert.equal(r.cleanup.verified, true)
    assert.match(r.errors[0].message, /PLUGIN_INSTALL_EXIT:1/)
    assert.doesNotMatch(JSON.stringify(r), /private-install-detail/)
  } finally { s.cleanup() }
})

test('stops before host spawn when wrong 0.4.0-rc.1 asar fingerprint or pre-existing Card031 fixture or stale events', async () => {
  for (const ov of [
    { computeFiles: () => ({ files: { ...makeFiles('S'), asar: shaFor('f') } }) },
    { sampleCardProcesses: () => [{ pid: 1234, path: 'C:\\old\\Card031.exe' }] },
  ]) {
    const s = setup(ov)
    try {
      const r = await runGuestTask(s.input, s.overrides)
      assert.equal(r.ok, false)
      assert.equal(s.spawnLog.some(x => x.args.includes('--profile')), false, 'host must never spawn on preflight failure')
    } finally { s.cleanup() }
  }
  // Stale events file is caught in preflight
  const s = setup()
  try {
    writeFileSync(win32.join(s.root, 'events.jsonl'), 'old')
    const r = await runGuestTask(s.input, s.overrides)
    assert.equal(r.ok, false)
    assert.equal(s.spawnLog.length, 0)
  } finally { s.cleanup() }
})

test('wrong window path/title aborts without writing launch file and without killing processes', async () => {
  for (const mw of [
    () => { throw new Error('CARD_WINDOW_TIMEOUT') },
    ({ cardPid, cardExe }) => ({ pid: cardPid, path: 'C:\\evil\\Card031.exe', title: 'Card031-x', start: '1', windowId: '1', sessionId: 7 }),
  ]) {
    const s = setup({ measureWindow: mw })
    try {
      const r = await runGuestTask(s.input, s.overrides)
      assert.equal(r.ok, false)
      assert.equal(r.launchWritten, false)
      assert.equal(existsSync(win32.join(s.root, 'host-launch.json')), false)
      for (const c of s.children) assert.equal(c.killCalls, 0, 'never kill child')
    } finally { s.cleanup() }
  }
})

test('non-whitelist elicit or replay is declined; authorization failure fails task without rerun', async () => {
  for (const mode of ['bad-app', 'replay']) {
    const s = setup({ elicitMode: mode, taskId: 'c031-el' + mode })
    try {
      const r = await runGuestTask(s.input, s.overrides)
      assert.equal(r.ok, false)
      assert.ok(s.elicitResults.length >= 1)
      if (mode === 'bad-app') assert.deepEqual(s.elicitResults.map(e => e.action), ['decline'])
      else {
        assert.deepEqual(s.elicitResults.map(e => e.action), ['accept', 'decline'], 'first use accepted once, replay declined')
        assert.ok(r.elicitAudit.some(a => !a.allowed), 'replay audited as rejected')
      }
      assert.equal(s.spawnLog.filter(x => x.args.includes('--profile')).length, 1, 'host spawned once only')
      for (const c of s.children) assert.equal(c.killCalls, 0)
    } finally { s.cleanup() }
  }
})

test('outer 45s timeout rejects late verified receipt, sets outerTimedOut, never kills or reruns', async () => {
  const s = setup({ outerTimeout: true, taskId: 'c031-outerto' })
  try {
    const r = await runGuestTask(s.input, { ...s.overrides, cleanupGraceMs: 80, finalEofGraceMs: 20 })
    assert.equal(r.outerTimedOut, true)
    assert.equal(r.ok, false, 'late verified:true after outer deadline must not be accepted')
    assert.equal(r.report?.verified, true, 'late result may exist on disk but outerTimedOut still refuses')
    assert.equal(s.spawnLog.filter(x => x.args.includes('--profile')).length, 1)
    for (const c of s.children) assert.equal(c.killCalls, 0)
  } finally { s.cleanup() }
})

test('cleanup remaining process or unverified report cleanup makes receipt fail closed', async () => {
  const s1 = setup({ verifyNoRemainingProcesses: () => ({ verified: false, remaining: [{ pid: 999 }] }) })
  try {
    const r = await runGuestTask(s1.input, s1.overrides)
    assert.equal(r.ok, false)
    assert.equal(r.cleanup.verified, false)
  } finally { s1.cleanup() }
  const s2 = setup({ cleanupReportOk: false })
  try {
    const r = await runGuestTask(s2.input, s2.overrides)
    assert.equal(r.ok, false)
  } finally { s2.cleanup() }
})
test('PowerShell 5.1 empty process lists stay flat, without enumerating a real desktop', async () => {
  const isolated = (exe, args, opts) => {
    const encode = args.at(-1).split('ConvertTo-Json').at(-1)
    assert.match(encode, /^ -InputObject [()$a-z,]+ -Compress$/)
    return spawn(exe, [...args.slice(0, -1), '$rows=@();ConvertTo-Json' + encode], opts)
  }
  assert.deepEqual(await defaultSampleCardProcesses(isolated, process.env), [])
  const result = await defaultVerifyNoRemainingProcesses(isolated, process.env, {root:'test',selfPid:1})
  assert.equal(result.verified,true)
})
test('target spawn error still records first failure, checks cleanup and never writes launch', async () => {
  const s = setup({ spawnDenied: true })
  try {
    const receipt = await runGuestTask(s.input, s.overrides)
    assert.equal(receipt.ok, false)
    assert.equal(receipt.launchWritten, false)
    assert.equal(receipt.cleanup.verified, true)
    assert.equal(s.children.some(c => c.killCalls), false)
    assert.equal(s.spawnLog.filter(c => c.exe.endsWith('Card031.exe')).length, 1)
    const disk = JSON.parse(readFileSync(win32.join(s.root, 'lab-receipt.json'), 'utf8'))
    assert.match(disk.errors[0].message, /CARD_SPAWN_FAILED:EACCES/)
    assert.doesNotMatch(JSON.stringify(disk), /private detail/)
  } finally { s.cleanup() }
})
