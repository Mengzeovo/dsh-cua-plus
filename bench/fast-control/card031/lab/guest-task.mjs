import assert from 'node:assert/strict'
import { spawn as nodeSpawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, realpathSync, readdirSync } from 'node:fs'
import { win32 } from 'node:path'
import { pathToFileURL } from 'node:url'
import { checkInteractiveDoctor } from '../../../rc4/host/guard.mjs'
import { createMcpStdioClient } from './mcp-stdio.mjs'
import { createCardElicitMatcher } from './elicit.mjs'
import { offlineEnv } from '../../../rc4/host/plus.mjs'
import { atomicWriteJson } from '../host/host.mjs'
import { OUTER_SIGNAL_MS, DSH_ASAR_SHA256, assertHostEntryRel } from './plan.mjs'
const PINS_PROBE_REL = 'bench/fast-control/card031/lab/pins-probe.mjs'
const PRELAUNCH_READY_TIMEOUT_MS = 30000

const spawnCode = e => ['ENOENT', 'EACCES', 'EPERM', 'EINVAL', 'ENOMEM'].includes(e?.code) ? e.code : 'OTHER'

function cleanHostEnv(env, { root, home, side }) {
  const out = { ...cleanPlainEnv(env), ...offlineEnv(home) }
  out.ELECTRON_RUN_AS_NODE = '1'
  out.DSH_HOME = home
  out.DSH_CUA_HOME = home
  out.DSH_CUA_ENV = 'vm'
  out.DSH_CUA_CONSENT = 'elicit'
  out.DSH_INSTALL_ROOT = root
  out.DSH_INSTALL_DIR = win32.join(root, 'resources/app.asar/dsh/node_modules/@deepseek-ai/dsh')
  if (side === 'P') {
    out.DSH_CUA_PATCH = win32.join(root, 'plus/dev/cua-mcp.patch.yml')
    out.DSH_CUA_PLUS_DIR = win32.join(root, 'plus')
  }
  return out
}

function cleanPlainEnv(env) {
  const out = Object.fromEntries(Object.entries(env).filter(([k]) => !/^(DSH_|NODE_OPTIONS|CARD031_|ELECTRON_)/i.test(k)))
  return out
}

function validateGuestInput(raw) {
  assert.ok(raw && typeof raw === 'object' && !Array.isArray(raw), 'INPUT_OBJECT')
  assert.match(raw.taskId, /^[a-zA-Z0-9_-]{1,64}$/, 'TASK_ID')
  assert.ok(raw.side === 'S' || raw.side === 'P', 'SIDE')
  assert.ok(raw.scenario === 'clear' || raw.scenario === 'delayed', 'SCENARIO')
  assert.ok(typeof raw.batchId === 'string' && /^[A-Za-z0-9][A-Za-z0-9-]{1,31}$/.test(raw.batchId), 'BATCH_ID')
  assert.match(raw.revision, /^[0-9a-f]{40}$/, 'REVISION')
  assert.equal(raw.signalTimeoutMs ?? OUTER_SIGNAL_MS, OUTER_SIGNAL_MS, 'OUTER_SIGNAL_MUST_BE_45000')
  const hostEntryRel = assertHostEntryRel(raw.hostEntryRel)
  checkInteractiveDoctor(raw.doctor)
  assert.ok(raw.doctor.machine === 'DSH-CUA-WIN11', 'DOCTOR_MACHINE')
  return { ...raw, hostEntryRel, signalTimeoutMs: OUTER_SIGNAL_MS }
}

const psQuote = s => "'" + String(s).replace(/'/g, "''") + "'"

// Never kills a child; on timeout marks timedOut and resolves so caller can do verification/cleanup only.
function runProcess(spawnImpl, exe, args, { env, cwd, timeoutMs = 60000, stdio = ['ignore', 'pipe', 'pipe'], windowsHide = true } = {}) {
  return new Promise((resolve, reject) => {
    let child
    try { child = spawnImpl(exe, args, { env, cwd, stdio, windowsHide }) } catch (e) { reject(e); return }
    let stdout = '', stderr = '', settled = false
    child.stdout?.setEncoding('utf8').on('data', d => { stdout = (stdout + d).slice(-8_000_000) })
    child.stderr?.setEncoding('utf8').on('data', d => { stderr = (stderr + d).slice(-64_000) })
    const finish = value => { if (!settled) { settled = true; clearTimeout(timer); resolve(value) } }
    const timer = setTimeout(() => finish({ code: null, signal: null, timedOut: true, stdout, stderr }), timeoutMs)
    child.on('error', e => { if (!settled) { settled = true; clearTimeout(timer); reject(e) } })
    child.on('close', (code, signal) => finish({ code, signal, timedOut: false, stdout, stderr }))
  })
}

function runPs(spawnImpl, script, env) {
  return runProcess(spawnImpl, 'powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    timeoutMs: 30000, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env: env ?? process.env,
  }).then(r => {
    if (r.code !== 0 || r.timedOut) throw new Error('PS_FAILED:' + (r.timedOut ? 'TIMEOUT' : r.code) + ':' + r.stderr.slice(-600))
    return r.stdout.trim() ? JSON.parse(r.stdout.trim()) : null
  })
}

export function defaultSampleCardProcesses(spawnImpl, env) {
  const script = "$rows = @(Get-CimInstance Win32_Process -Filter \"Name='Card031.exe'\" | ForEach-Object { $p = Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue; @{ pid = $_.ProcessId; path = $_.ExecutablePath; start = $(if ($p) { [string]$p.StartTime.ToUniversalTime().Ticks } else { '' }); sessionId = $_.SessionId; title = $(if ($p) { $p.MainWindowTitle } else { '' }) } }); ConvertTo-Json -InputObject $rows -Compress"
  return runPs(spawnImpl, script, env).then(v => (v == null ? [] : Array.isArray(v) ? v : [v]))
}

function defaultMeasureWindow(spawnImpl, env, { cardExe, cardPid, taskId, timeoutMs = 5000 }) {
  const title = 'Card031-' + taskId
  const script = [
    `$deadline = [DateTime]::UtcNow.AddMilliseconds(${timeoutMs})`,
    'while ($true) {',
    `  $p = Get-Process -Id ${Number(cardPid)} -ErrorAction SilentlyContinue`,
    '  if ($null -eq $p) { throw "CARD_EXITED_BEFORE_WINDOW" }',
    `  if ($p.MainWindowHandle -ne 0 -and $p.MainWindowTitle -eq ${psQuote(title)} -and $p.Path) { break }`,
    '  if ([DateTime]::UtcNow -gt $deadline) { throw "CARD_WINDOW_TIMEOUT" }',
    '  Start-Sleep -Milliseconds 25',
    '}',
    '@{ pid = $p.Id; path = $p.Path; title = $p.MainWindowTitle; start = [string]$p.StartTime.ToUniversalTime().Ticks; windowId = [string]$p.MainWindowHandle.ToInt64(); sessionId = $p.SessionId } | ConvertTo-Json -Compress',
  ].join('\n')
  return runPs(spawnImpl, script, env).then(m => {
    assert.equal(m.pid, cardPid, 'WINDOW_PID')
    assert.equal(m.path, cardExe, 'WINDOW_PATH')
    assert.equal(m.title, title, 'WINDOW_TITLE')
    assert.match(String(m.start), /^[1-9][0-9]*$/, 'WINDOW_START')
    assert.match(String(m.windowId), /^[1-9][0-9]{0,19}$/, 'WINDOW_ID')
    return { pid: m.pid, path: m.path, title: m.title, start: String(m.start), windowId: String(m.windowId), sessionId: m.sessionId }
  })
}

export function defaultVerifyNoRemainingProcesses(spawnImpl, env, { root, cardPid, hostPid, selfPid }) {
  const list = [cardPid, hostPid].filter(Number.isSafeInteger).map(Number).join(',')
  const script = [
    `$root = ${psQuote(root)}`,
    `$self = ${Number(selfPid)}`,
    `$pids = @(${list})`,
    "$rows = @(Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.ProcessId -ne $self -and (( $_.ExecutablePath -and $_.ExecutablePath.StartsWith($root + '\\', [System.StringComparison]::Ordinal) ) -or ( ($pids -contains $_.ProcessId) -and @('DeepSeek Harness.exe','dsh-cua-windows.exe','Card031.exe') -contains $_.Name ) -or ( $_.Name -eq 'node.exe' -and $_.CommandLine -and $_.CommandLine.Contains($root) )) } | Select-Object @{n='pid';e={$_.ProcessId}}, @{n='name';e={$_.Name}}, @{n='path';e={$_.ExecutablePath}})",
    'ConvertTo-Json -InputObject $rows -Compress',
  ].join('\n')
  return runPs(spawnImpl, script, env).then(v => {
    const remaining = v == null ? [] : Array.isArray(v) ? v : [v]
    return { verified: remaining.length === 0, remaining }
  })
}

function defaultComputeFiles(spawnImpl, env, { root, side }) {
  const exe = win32.join(root, 'DeepSeek Harness.exe')
  const probePath = win32.join(root, ...PINS_PROBE_REL.split('/'))
  return runProcess(spawnImpl, exe, ['--expose-internals', probePath, root, side], {
    env: { ...cleanPlainEnv(env), ELECTRON_RUN_AS_NODE: '1' }, cwd: root, timeoutMs: 30000,
  }).then(r => {
    if (r.code !== 0 || r.timedOut) throw new Error('PINS_PROBE_FAILED:' + (r.timedOut ? 'TIMEOUT' : r.code) + ':' + r.stderr.slice(-800))
    return JSON.parse(r.stdout.trim())
  })
}

function createDefaultDeps(overrides = {}) {
  const spawnImpl = overrides.spawn ?? nodeSpawn
  const env = overrides.env ?? process.env
  return {
    env,
    now: overrides.now ?? (() => performance.now()),
    setTimeout: overrides.setTimeout ?? ((fn, ms) => setTimeout(fn, ms)),
    clearTimeout: overrides.clearTimeout ?? (id => clearTimeout(id)),
    sleep: overrides.sleep ?? (ms => new Promise(r => setTimeout(r, ms))),
    spawn: spawnImpl,
    existsSync: overrides.existsSync ?? existsSync,
    readFileSync: overrides.readFileSync ?? readFileSync,
    mkdirSync: overrides.mkdirSync ?? mkdirSync,
    readdirSync: overrides.readdirSync ?? readdirSync,
    realpathSync: overrides.realpathSync ?? realpathSync,
    computeFiles: overrides.computeFiles ?? (args => defaultComputeFiles(spawnImpl, env, args)),
    sampleCardProcesses: overrides.sampleCardProcesses ?? (() => defaultSampleCardProcesses(spawnImpl, env)),
    measureWindow: overrides.measureWindow ?? (args => defaultMeasureWindow(spawnImpl, env, args)),
    verifyNoRemainingProcesses: overrides.verifyNoRemainingProcesses ?? (args => defaultVerifyNoRemainingProcesses(spawnImpl, env, args)),
  }
}

const durationBetween = (marks, a, b) => (marks[a] === undefined || marks[b] === undefined ? null : marks[b] - marks[a])

export async function runGuestTask(rawInput, overrides = {}) {
  const deps = createDefaultDeps(overrides)
  const now = () => deps.now()
  const t0 = now()
  const marks = { taskStart: 0 }
  const mark = key => { marks[key] = now() - t0; return marks[key] }
  const io = {
    exists: deps.existsSync, read: p => deps.readFileSync(p, 'utf8'),
  }
  const errors = []
  const fail = (stage, e) => errors.push({ stage, message: String(e?.stack ?? e?.message ?? e).slice(0, 2000) })
  const receipt = {
    ok: false, schema: 'card031-lab-receipt/1', clock: 'guest-controller-monotonic-relative-ms',
    taskId: null, side: null, scenario: null, batchId: null, outerSignalMs: OUTER_SIGNAL_MS,
    outerTimedOut: false, readyReceived: false, launchWritten: false, pins: null, preLaunchFixtures: null,
    elicitAudit: [], mcpStats: null, timings: null, childReported: null, report: null, hostResultMeta: null,
    cleanup: null, errors,
  }
  let input = null, root = null, hostChild = null, cardChild = null, mcp = null
  let elicitor = null, currentLaunch = null, hostClosed = false, hostExitCode = null
  let hostExitAt = null, cardExitAt = null, hostCloseAt = null, hostClosedResolve = null
  const hostClosedPromise = new Promise(r => { hostClosedResolve = r })
  let hostStderrReady = null, doneObservedAt = null, stderrTail = ''
  let hostResultRaw = null, cleanupInfo = { verified: false, remaining: ['NOT_RUN'] }

  const graceWait = (promise, ms) => new Promise(resolve => {
    let settled = false
    const timer = deps.setTimeout(() => { if (!settled) { settled = true; resolve({ done: false }) } }, ms)
    timer?.unref?.()
    promise.then(
      v => { if (!settled) { settled = true; deps.clearTimeout(timer); resolve({ done: true, v }) } },
      () => { if (!settled) { settled = true; deps.clearTimeout(timer); resolve({ done: false }) } },
    )
  })

  try {
    input = validateGuestInput(rawInput)
    Object.assign(receipt, { taskId: input.taskId, side: input.side, scenario: input.scenario, batchId: input.batchId })
    assert.equal(deps.env.COMPUTERNAME, 'DSH-CUA-WIN11', 'COMPUTERNAME_NOT_VM')
    assert.ok(deps.env.DSH_CUA_CONSENT !== 'allow', 'CONSENT_ALLOW_FORBIDDEN')
    root = deps.realpathSync(input.root)
    assert.equal(win32.basename(root), 'card031-' + input.taskId, 'ROOT_BASENAME')
    const exe = win32.join(root, 'DeepSeek Harness.exe')
    const cardExe = win32.join(root, 'Card031.exe')
    const patch = win32.join(root, 'plus/dev/cua-mcp.patch.yml')
    const home = win32.join(root, 'home')
    const eventsPath = win32.join(root, 'events.jsonl')
    const resultPath = win32.join(root, 'host-result.json')
    const launchPath = win32.join(root, 'host-launch.json')
    const readyPath = win32.join(root, 'host-ready.json')
    const hostConfigPath = win32.join(root, 'lab-task.json')

    assert.ok(!io.exists(eventsPath), 'STALE_EVENTS')
    for (const p of [resultPath, launchPath, readyPath, hostConfigPath]) assert.ok(!io.exists(p), 'STALE_CONTROL_FILE:' + win32.basename(p))
    assert.ok(!io.exists(home), 'FRESH_HOME_NOT_ABSENT')
    deps.mkdirSync(home, { recursive: true })
    assert.equal(deps.readdirSync(home).length, 0, 'FRESH_HOME_EMPTY')
    const isolated = offlineEnv(home)
    for (const d of [isolated.TEMP, isolated.APPDATA, isolated.LOCALAPPDATA, isolated.PNPM_HOME]) deps.mkdirSync(d)
    mark('freshHomeCreated')

    const measured = await deps.computeFiles({ root, side: input.side })
    const filesObj = measured.files ?? measured
    assert.equal(filesObj.asar, DSH_ASAR_SHA256, 'PINS_ASAR_NOT_PINNED')
    if (input.expectedFiles) {
      for (const k of ['archive', 'target', 'electronExe', 'asar']) {
        if (input.expectedFiles[k]) assert.equal(filesObj[k], input.expectedFiles[k], 'SHARED_FILE_MISMATCH:' + k)
      }
    }
    const pins = { root, side: input.side, revision: input.revision, batchId: input.batchId, files: filesObj }
    receipt.pins = pins
    mark('pinsComputed')

    receipt.preLaunchFixtures = await deps.sampleCardProcesses()
    assert.ok(Array.isArray(receipt.preLaunchFixtures) && receipt.preLaunchFixtures.length === 0, 'PRELAUNCH_FIXTURE_PRESENT')
    mark('preLaunchSampled')

    if (input.side === 'P') {
      // Desktop supplies the pinned pnpm launcher. The generic CLI looks for pnpm on PATH.
      const desktopCli = win32.join(root, 'resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js')
      const linkSpec = 'link:' + win32.join(root, 'plus').replace(/\\/g, '/')
      const plugEnv = cleanHostEnv(deps.env, { root, home, side: 'S' })
      const plug = await runProcess(deps.spawn, exe, ['--expose-internals', desktopCli, 'plugin', '--profile', 'cua-mcp', 'add', linkSpec],
        { env: plugEnv, cwd: root, timeoutMs: 60000 })
      assert.equal(plug.timedOut, false, 'PLUGIN_INSTALL_TIMEOUT')
      assert.equal(plug.code, 0, 'PLUGIN_INSTALL_EXIT:' + plug.code)
      mark('pluginInstalled')
    }

    const hostConfig = { taskId: input.taskId, side: input.side, scenario: input.scenario, root, pins,
      doctor: input.doctor, resultPath, launchPath, readyPath, signalTimeoutMs: OUTER_SIGNAL_MS }
    atomicWriteJson(hostConfigPath, hostConfig)

    const hostEnv = cleanHostEnv(deps.env, { root, home, side: input.side })
    hostEnv.CARD031_LAB_CONFIG = hostConfigPath
    const entryAbs = win32.join(root, ...input.hostEntryRel.split('/'))
    const hostArgs = ['--expose-internals', entryAbs, '--profile', 'cua-mcp', ...(input.side === 'P' ? ['--patch', patch] : [])]
    const expires = now() + OUTER_SIGNAL_MS
    mark('hostSpawnCall')
    hostChild = deps.spawn(exe, hostArgs, { env: hostEnv, cwd: root, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    hostChild.once('error', e => fail('host-spawn', new Error('HOST_SPAWN_FAILED:' + spawnCode(e))))
    hostChild.once('spawn', () => mark('hostSpawnEvent'))
    hostChild.once('exit', code => { hostExitCode = code; hostExitAt = now() - t0; mark('hostExit') })
    hostChild.once('close', code => {
      hostClosed = true; if (hostExitCode === null) hostExitCode = code
      hostCloseAt = now() - t0; mark('hostClose')
      hostClosedResolve()
    })
    let errBuf = ''
    hostChild.stderr?.setEncoding('utf8').on('data', d => {
      stderrTail = (stderrTail + d).slice(-16_000)
      errBuf = (errBuf + d).slice(-256_000)
      const lines = errBuf.split('\n'); errBuf = lines.pop() ?? ''
      for (const line of lines) {
        if (!line.startsWith('CARD031_HOST ')) continue
        try {
          const msg = JSON.parse(line.slice('CARD031_HOST '.length))
          if (msg.type === 'ready') hostStderrReady = msg
          if (msg.type === 'done') doneObservedAt = now() - t0
        } catch {}
      }
    })
    mcp = createMcpStdioClient({ child: hostChild, onElicit: params => (elicitor ? elicitor.answer(params) : Promise.resolve({ action: 'decline' })) })

    // MCP initialize + notifications/initialized (with elicitation.form capability), racing ready with pre-ready 45s budget.
    const readyTimeoutMs = overrides.readyTimeoutMs ?? PRELAUNCH_READY_TIMEOUT_MS
    const initPromise = mcp.initialize({ timeoutMs: readyTimeoutMs }).then(() => mark('mcpInitialized')).catch(e => { fail('mcp-init', e); return null })
    const readyDeadline = now() + readyTimeoutMs
    let readyInfo = null
    while (now() < readyDeadline) {
      if (hostStderrReady) { readyInfo = hostStderrReady; break }
      if (io.exists(readyPath)) {
        try { const data = JSON.parse(io.read(readyPath)); if (data && data.type === 'ready') { readyInfo = data; break } } catch {}
      }
      if (hostClosed) break
      await deps.sleep(20)
    }
    assert.ok(readyInfo, 'HOST_NOT_READY:' + (hostClosed ? 'EXITED_' + hostExitCode : 'TIMEOUT'))
    assert.equal(readyInfo.pid, hostChild.pid, 'READY_PID_MISMATCH')
    if (readyInfo.side !== undefined) assert.equal(readyInfo.side, input.side, 'READY_SIDE_MISMATCH')
    receipt.readyReceived = true
    receipt.readySource = hostStderrReady ? 'stderr' : 'file'
    mark('readyReceived')
    await initPromise
    assert.equal(readyInfo.batchId, input.batchId)
    assert.equal(readyInfo.taskId, input.taskId)
    assert.ok(!hostClosed && !errors.length && now() < expires, 'MCP_NOT_READY')

    // Host is ready and has already called prepareGuest; now start Card031 independently.
    mark('cardSpawnCall')
    const cardEnv = cleanPlainEnv(deps.env)
    cardChild = deps.spawn(cardExe, [input.taskId, input.scenario, eventsPath], { cwd: root, env: cardEnv, stdio: 'ignore', windowsHide: false })
    const started = new Promise((resolve, reject) => {
      cardChild.once('error', e => reject(new Error('CARD_SPAWN_FAILED:' + spawnCode(e))))
      cardChild.once('spawn', () => { mark('cardSpawnEvent'); resolve() })
    })
    cardChild.once('exit', () => { cardExitAt = now() - t0; mark('cardExit') })
    cardChild.once('close', () => { mark('cardClose') })
    await started
    assert.ok(cardChild.pid, 'CARD_SPAWN_NO_PID')

    const measuredWindow = await deps.measureWindow({ cardExe, cardPid: cardChild.pid, taskId: input.taskId })
    mark('cardWindowMeasured')
    assert.equal(measuredWindow.pid, cardChild.pid, 'CARD_PID_CHANGED')
    assert.equal(measuredWindow.path, cardExe, 'CARD_PATH_MISMATCH')
    if (measuredWindow.sessionId !== undefined) assert.equal(measuredWindow.sessionId, input.doctor.session.sid, 'CARD_SESSION_MISMATCH')
    currentLaunch = { taskId: input.taskId, scenario: input.scenario, pid: measuredWindow.pid, start: measuredWindow.start, windowId: measuredWindow.windowId }

    // Build strict single-use elicitation matcher bound to launch identity BEFORE host can observe launch file.
    elicitor = createCardElicitMatcher({ launch: currentLaunch, cardExe, taskId: input.taskId, sid: input.doctor.session.sid,
      preLaunchFixtures: receipt.preLaunchFixtures, liveSample: () => deps.sampleCardProcesses() })
    assert.ok(!hostClosed && now() < expires, 'HOST_EXPIRED')
    receipt.launch = { ...currentLaunch, sessionId: measuredWindow.sessionId, path: measuredWindow.path }
    atomicWriteJson(launchPath, { type: 'launch', launch: currentLaunch })
    receipt.launchWritten = true
    mark('launchWritten')

    // Never renew the parent budget at the launch handoff.
    const remainingMs = Math.max(0, expires - now())
    const outerRace = await graceWait(hostClosedPromise, remainingMs)
    if (!outerRace.done || now() >= expires) {
      receipt.outerTimedOut = true
      mark('outerDeadlineFired')
      // Cleanup-only bounded grace for host's own 45s signal and dispose; never extends business work.
      const firstGrace = await graceWait(hostClosedPromise, overrides.cleanupGraceMs ?? 30000)
      if (!firstGrace.done && hostChild.stdin && !hostChild.stdin.destroyed) {
        try { hostChild.stdin.end() } catch {}
        await graceWait(hostClosedPromise, overrides.finalEofGraceMs ?? 10000)
      }
    }
  } catch (e) {
    fail('run', e)
    // Pre-launch/abort failure: give host time for its own 30s launch timeout or graceful disposal; never force-kill.
    if (hostChild && !hostClosed) {
      const w1 = await graceWait(hostClosedPromise, overrides.preLaunchAbortGraceMs ?? 35000)
      if (!w1.done && hostChild.stdin && !hostChild.stdin.destroyed) {
        try { hostChild.stdin.end() } catch {}
        await graceWait(hostClosedPromise, overrides.finalEofGraceMs ?? 10000)
      }
    }
  } finally {
    mark('hostWaitEnded')
    if (mcp) { try { mcp.close(); receipt.mcpStats = mcp.stats } catch {} }
    if (elicitor) receipt.elicitAudit = elicitor.audit.map(a => ({ allowed: a.allowed, reason: a.reason, choice: a.choice }))
    // Read host result file once (never trust partial files; entry.mjs writes atomically).
    if (root) {
      const resultPath = win32.join(root, 'host-result.json')
      if (io.exists(resultPath)) {
        try {
          hostResultRaw = JSON.parse(io.read(resultPath))
          receipt.hostResultMeta = { ok: hostResultRaw.ok, hasError: Boolean(hostResultRaw.error), batchId: hostResultRaw.batchId ?? null }
          receipt.report = hostResultRaw.report ?? null
        } catch (e) { fail('result-read', e) }
      }
    }
    mark('cleanupCheckStart')
    try {
      cleanupInfo = await deps.verifyNoRemainingProcesses({
        root: root ?? input?.root, cardPid: cardChild?.pid, hostPid: hostChild?.pid, selfPid: process.pid,
      })
      const afterFixtures = await deps.sampleCardProcesses()
      cleanupInfo.fixturesAfter = afterFixtures
      if (afterFixtures.length !== 0) { cleanupInfo.verified = false }
    } catch (e) {
      cleanupInfo = { verified: false, remaining: ['CLEANUP_CHECK_ERROR'], error: String(e?.message ?? e) }
    }
    mark('cleanupCheckEnd')
    receipt.cleanup = { ...cleanupInfo, cardExitAt: marks.cardExit ?? null, cardCloseAt: marks.cardClose ?? null }
    receipt.doneObservedAt = doneObservedAt

    const rep = receipt.report
    const reportOk = Boolean(rep && rep.verified === true && rep.cleanup?.verified === true &&
      rep.taskId === input?.taskId && rep.side === input?.side && rep.scenario === input?.scenario)
    receipt.childReported = rep ? { elapsedMs: rep.elapsedMs ?? null, receiptAt: rep.receiptAt ?? null, cleanupAt: rep.cleanup?.at ?? null,
      clock: 'host-process performance.now() relative values; never subtracted from parent monotonic marks' } : null
    receipt.timings = {
      marks,
      durations: {
        hostSpawnToReadyMs: durationBetween(marks, 'hostSpawnCall', 'readyReceived'),
        readyToCardSpawnMs: durationBetween(marks, 'readyReceived', 'cardSpawnCall'),
        cardSpawnToWindowMeasuredMs: durationBetween(marks, 'cardSpawnCall', 'cardWindowMeasured'),
        windowMeasuredToLaunchWrittenMs: durationBetween(marks, 'cardWindowMeasured', 'launchWritten'),
        launchWrittenToHostExitMs: durationBetween(marks, 'launchWritten', 'hostExit'),
        launchWrittenToHostCloseMs: durationBetween(marks, 'launchWritten', 'hostClose'),
        hostSpawnToHostCloseMs: durationBetween(marks, 'hostSpawnCall', 'hostClose'),
        guestCleanupCheckMs: durationBetween(marks, 'cleanupCheckStart', 'cleanupCheckEnd'),
      },
      hostExitCode,
      hostExitObservedAtMs: hostExitAt === null ? null : hostExitAt,
      hostCloseObservedAtMs: hostCloseAt === null ? null : hostCloseAt,
    }
    const approved = receipt.elicitAudit.length === 1 && receipt.elicitAudit[0].allowed === true
    receipt.ok = approved && receipt.hostResultMeta?.batchId === input?.batchId && errors.length === 0 && !receipt.outerTimedOut && receipt.readyReceived && receipt.launchWritten &&
      hostExitCode === 0 && receipt.hostResultMeta?.ok === true && reportOk && cleanupInfo.verified === true
    if (!receipt.ok && errors.length === 0) {
      errors.push({ stage: 'verdict', message: 'Task not verified: ' + JSON.stringify({ outerTimedOut: receipt.outerTimedOut, hostExitCode, reportOk, cleanupVerified: cleanupInfo.verified, reason: rep?.reason ?? null }) })
    }
    if (root) { try { atomicWriteJson(win32.join(root, 'lab-receipt.json'), receipt) } catch (e) { fail('receipt-write', e) } }
  }
  return receipt
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const idx = process.argv.indexOf('--input')
  const inputPath = idx >= 0 ? process.argv[idx + 1] : process.argv[2]
  let result
  try {
    result = await runGuestTask(JSON.parse(readFileSync(inputPath, 'utf8')))
  } catch (e) {
    result = { ok: false, error: String(e?.stack ?? e) }
  }
  process.exitCode = result.ok ? 0 : 1
}
