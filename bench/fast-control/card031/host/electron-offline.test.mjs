// Offline-only Electron integration tests. Uses installed Electron as an execution carrier in an isolated
// %LOCALAPPDATA% home; never launches Card031, never calls desktop methods, never requests a model, never uses
// a custom approval answerer. Results are NOT real-machine evidence.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import { win32 } from 'node:path'
import test from 'node:test'
import { assemblePlusFromBuild } from '../lab/runtime.mjs'
import { pathToFileURL } from 'node:url'

const electronExe = process.env.DSH_NODE_EXECUTABLE || process.env.DSH_ELECTRON_EXECUTABLE
const asarScope = process.env.DSH_INSTALL_DIR && win32.dirname(process.env.DSH_INSTALL_DIR)
const hasElectron = process.platform === 'win32' && Boolean(asarScope && electronExe && fs.existsSync(electronExe))
const repoRoot = win32.resolve(import.meta.dirname, '../../../..')
const entryPath = win32.join(repoRoot, 'bench/fast-control/card031/host/entry.mjs')
const runHostUrl = pathToFileURL(win32.join(repoRoot, 'bench/fast-control/card031/host/run-host.mjs')).href

const doctor = { machine: 'DSH-CUA-WIN11', feature: 'doctor', ready: true,
  desktop: { sessionFlags: 1, locked: false, logonUI: false, idleMs: 2100 },
  session: { vm: 'VMware', sid: 1, shell: true, busy: [] } }

function tempRoot(taskId, side) {
  const base = fs.mkdtempSync(win32.join(process.env.LOCALAPPDATA, 'c031-host-offline-'))
  const root = win32.join(base, 'card031-' + taskId)
  fs.mkdirSync(win32.join(root, 'home'), { recursive: true })
  const pins = { root, side, revision: 'a'.repeat(40), batchId: 'offline-' + taskId,
    files: { archive: '1'.repeat(64), target: '2'.repeat(64), electronExe: '3'.repeat(64), asar: '4'.repeat(64),
      exe: '5'.repeat(64), js: '6'.repeat(64), protocol: '7'.repeat(64), patch: side === 'P' ? '8'.repeat(64) : null } }
  return { base, root, home: win32.join(root, 'home'), pins }
}

function baseEnv(root, home) {
  return { ...process.env, ELECTRON_RUN_AS_NODE: '1', DSH_HOME: home, DSH_CUA_HOME: home,
    DSH_CUA_ENV: 'vm', DSH_CUA_CONSENT: 'elicit', DSH_INSTALL_DIR: win32.join(asarScope, 'dsh') }
}

function attachMcpClient(child, { allowApps = [] } = {}) {
  const pending = new Map()
  const elicitations = []
  const nonJson = []
  let stderr = '', buf = '', seq = 0
  const send = msg => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n')
  const answer = params => {
    const text = JSON.stringify(params)
    const allowed = allowApps.some(re => re.test(text))
    const [field, schema] = Object.entries(params?.requestedSchema?.properties ?? {})[0] ?? []
    const options = schema?.enum ?? schema?.oneOf?.map(o => o.const) ?? []
    const choice = allowed ? options.find(o => o === 'Allow for this session') : undefined
    return field && choice ? { action: 'accept', content: { [field]: choice } } : { action: 'decline' }
  }
  child.stdout.setEncoding('utf8').on('data', d => {
    buf += d
    let idx
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim(); buf = buf.slice(idx + 1)
      if (!line) continue
      let msg; try { msg = JSON.parse(line) } catch { nonJson.push(line.slice(0, 120)); continue }
      if (msg.method && msg.id !== undefined) {
        if (msg.method === 'elicitation/create') { const result = answer(msg.params); elicitations.push({ params: msg.params, result }); send({ id: msg.id, result }) }
        else if (msg.method === 'ping') send({ id: msg.id, result: {} })
        else send({ id: msg.id, error: { code: -32601, message: 'unsupported' } })
      } else if (msg.id !== undefined && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id) }
    }
  })
  child.stderr.setEncoding('utf8').on('data', d => { stderr += d })
  child.on('exit', code => { for (const resolve of pending.values()) resolve({ error: { message: 'child exited ' + code } }); pending.clear() })
  const request = (method, params, timeoutMs = 20000) => new Promise((resolve, reject) => {
    const id = ++seq
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('MCP timeout ' + method)) }, timeoutMs)
    pending.set(id, msg => { clearTimeout(timer); msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result) })
    send({ id, method, params })
  })
  const exited = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { child.stdin.end(); reject(new Error('Offline MCP timeout')) }, 60000)
    child.once('error', reject)
    child.once('close', (code, signal) => { clearTimeout(timeout); resolve({ code, signal }) })
  })
  return {
    elicitations, nonJson, stderr: () => stderr, exited,
    async initialize() {
      const init = await request('initialize', { protocolVersion: '2025-06-18',
        capabilities: { elicitation: { form: {} } }, clientInfo: { name: 'card031-offline-client', version: '0.1.0' } })
      send({ method: 'notifications/initialized' })
      return init
    },
    request,
  }
}

test('S entry.mjs real Electron profile: checkRegistration passes, prepareGuest rejects non-isolated guest at stage prepare', { skip: !hasElectron, timeout: 90000 }, async t => {
  const { base, root, home, pins } = tempRoot('es01', 'S')
  t.after(() => fs.rmSync(base, { recursive: true, force: true }))
  const resultPath = win32.join(root, 'host-result.json')
  const cfgPath = win32.join(root, 'lab-task.json')
  fs.writeFileSync(cfgPath, JSON.stringify({ taskId: 'es01', side: 'S', scenario: 'clear', root, pins, doctor, resultPath }))
  const env = baseEnv(root, home)
  env.CARD031_LAB_CONFIG = cfgPath
  const child = spawn(electronExe, ['--expose-internals', entryPath, '--profile', 'cua-mcp'], { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  const mcp = attachMcpClient(child)
  const mcpProbe = mcp.initialize().then(() => mcp.request('tools/list', {})).catch(() => null)
  const exit = await mcp.exited
  await mcpProbe
  assert.equal(exit.code, 2, mcp.stderr())
  const result = JSON.parse(fs.readFileSync(resultPath, 'utf8'))
  assert.equal(result.ok, false)
  assert.equal(result.stage, 'prepare')
  assert.equal(result.report, null)
  assert.match(result.error, /WRONG_GUEST|HOST_FAILURE/)
  assert.equal(result.batchId, 'offline-es01')
  assert.ok(result.hostClock.shutdownEndAt >= result.hostClock.shutdownStartAt)
  assert.ok(result.hostClock.releaseEndAt >= result.hostClock.releaseStartAt)
  assert.deepEqual(mcp.nonJson, [])
  assert.ok(!mcp.stderr().includes('"type":"ready"'))
})

function profileLink(home) {
  return win32.join(home, 'profiles/cua-mcp/node_modules/dsh-cua-plus')
}

function cleanupPlusHome({ base, root, home }) {
  const link = profileLink(home)
  const stat = fs.lstatSync(link, { throwIfNoEntry: false })
  if (stat) {
    assert.ok(stat.isSymbolicLink(), 'unexpected profile entry')
    assert.equal(fs.realpathSync(link), fs.realpathSync(win32.join(root, 'plus')))
    fs.rmdirSync(link) // Detach this junction only; never recurse through it.
  }
  assert.equal(fs.lstatSync(link, { throwIfNoEntry: false }), undefined)
  fs.rmSync(base, { recursive: true, force: true })
}

function prepareLinkedPlusHome(root, home) {
  const buildDir = process.env.CARD031_BUILT_PLUS
  assert.ok(buildDir && win32.isAbsolute(buildDir), 'set CARD031_BUILT_PLUS to the archive build root')
  assert.notEqual(fs.realpathSync(buildDir), fs.realpathSync(repoRoot), 'archive build required')
  const local = win32.join(root, 'plus')
  assemblePlusFromBuild({ buildDir, destDir: local })
  const patch = win32.join(root, 'plus/dev/cua-mcp.patch.yml')
  const profileDir = win32.join(home, 'profiles/cua-mcp')
  fs.mkdirSync(win32.join(profileDir, 'node_modules'), { recursive: true })
  fs.symlinkSync(local, profileLink(home), 'junction')
  fs.writeFileSync(win32.join(profileDir, 'package.json'), JSON.stringify({
    name: 'dsh-profile-cua-mcp', private: true, dependencies: { 'dsh-cua-plus': 'link:' + root + '/plus' },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-cua-mcp'] } },
  }, null, 2))
  return { patch, profileDir }
}

function runPEntry(t, id) {
  const { base, root, home, pins } = tempRoot(id, 'P')
  t.after(() => cleanupPlusHome({ base, root, home }))
  const { patch, profileDir } = prepareLinkedPlusHome(root, home)
  const resultPath = win32.join(root, 'host-result.json')
  const cfgPath = win32.join(root, 'lab-task.json')
  fs.writeFileSync(cfgPath, JSON.stringify({ taskId: id, side: 'P', scenario: 'clear', root, pins, doctor, resultPath }))
  const env = baseEnv(root, home)
  env.DSH_CUA_PATCH = patch
  env.DSH_CUA_PLUS_DIR = win32.join(root, 'plus')
  env.CARD031_LAB_CONFIG = cfgPath
  const run = async () => {
    const child = spawn(electronExe, ['--expose-internals', entryPath, '--profile', 'cua-mcp', '--patch', patch], { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    const mcp = attachMcpClient(child)
    await mcp.initialize()
    const exit = await mcp.exited
    const result = fs.existsSync(resultPath) ? JSON.parse(fs.readFileSync(resultPath, 'utf8')) : null
    assert.deepEqual(mcp.nonJson, [])
    return { exit, result, stderr: mcp.stderr() }
  }
  return { run, profileDir }
}

test('P: real profile registers and rejects a non-isolated guest before ready, without exemptions', { skip: !hasElectron, timeout: 90000 }, async t => {
  const { run } = runPEntry(t, 'epneg')
  const { exit, result } = await run()
  assert.ok(result, 'expected result JSON')
  assert.equal(result.ok, false)
  assert.equal(result.stage, 'prepare')
  assert.equal(result.report, null)
  assert.match(result.error, /WRONG_GUEST|HOST_FAILURE/)
  assert.equal(exit.code, 2)
})

test('Real original elicitation chain: external MCP whitelist client decisions flow to connection Agent, no host auto-approve', { skip: !hasElectron, timeout: 90000 }, async t => {
  const { base, root, home, pins } = tempRoot('echain', 'S')
  t.after(() => fs.rmSync(base, { recursive: true, force: true }))
  const outFile = win32.join(root, 'chain-out.json')
  const workerPath = win32.join(root, 'worker.mjs')
  const workerCode = [
    'import fs from "node:fs"',
    'import { runHostTask } from ' + JSON.stringify(runHostUrl),
    'const root = ' + JSON.stringify(root) + ', pins = ' + JSON.stringify(pins) + ', doctor = ' + JSON.stringify(doctor) + ', outFile = ' + JSON.stringify(outFile),
    'const result = await runHostTask({ pins, doctor, root, side: "S", scenario: "clear", taskId: "echain",',
    '  prepare: () => async ({ ctx, agent, signal }) => {',
    '    const call = { id: "arith-1", name: "cua_run_code", arguments: JSON.stringify({ code: "inspect(6 * 7)", description: "offline arithmetic" }) }',
    '    const exec = await ctx.tools.execute({ agent, signal, calls: [call] })',
    '    const q1 = await ctx.userQuestions.ask({ agent, signal, questions: [{ id: "q-allow", question: "Offline test allow Card031?", detail: "offline only", options: [{ label: "Allow for this session" }, { label: "Deny" }], intent: { kind: "approval", approve: "Allow for this session", reject: "Deny" } }] })',
    '    const q2 = await ctx.userQuestions.ask({ agent, signal, questions: [{ id: "q-deny", question: "Offline test Deny OtherApp?", detail: "offline only", options: [{ label: "Allow for this session" }, { label: "Deny" }], intent: { kind: "approval", approve: "Allow for this session", reject: "Deny" } }] })',
    '    return { verified: true, timeline: { note: "di report timeline untouched" }, exec: { isError: exec.results[0].result.isError, text: exec.results[0].result.content }, answers: [q1.answers[0].selected, q2.answers[0].selected] }',
    '  },',
    '  onReady: async () => ({ type: "launch", launch: { taskId: "echain", scenario: "clear", pid: 12345, start: "639000000000000001", windowId: "999" } }),',
    '})',
    'fs.writeFileSync(outFile, JSON.stringify(result, null, 2))',
    'process.exit(0)',
  ].join('\n')
  fs.writeFileSync(workerPath, workerCode)
  const child = spawn(electronExe, ['--expose-internals', workerPath, '--profile', 'cua-mcp'], { env: baseEnv(root, home), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  const mcp = attachMcpClient(child, { allowApps: [/Offline test allow Card031/] })
  await mcp.initialize()
  const exit = await mcp.exited
  assert.equal(exit.code, 0, mcp.stderr().slice(-2000))
  const result = JSON.parse(fs.readFileSync(outFile, 'utf8'))
  assert.equal(result.report.verified, true)
  assert.deepEqual(result.report.timeline, { note: 'di report timeline untouched' })
  assert.equal(result.report.exec.isError, false)
  assert.ok(result.report.exec.text.some(b => b.type === 'text' && b.text.includes('42')))
  assert.deepEqual(result.report.answers, [['Allow for this session'], ['Deny']])
  assert.equal(mcp.elicitations.length, 2, 'both questions must have crossed real MCP elicitation to external client')
  assert.equal(mcp.elicitations[0].result.action, 'accept')
  assert.equal(mcp.elicitations[1].result.action, 'decline')
  assert.equal(result.batchId, 'offline-echain')
  assert.ok(result.hostClock.shutdownEndAt >= result.hostClock.releaseEndAt)
  assert.deepEqual(mcp.nonJson, [])
})

test('P offline setup copies the payload before linking; no junction can lead to a checkout', { skip: !hasElectron }, t => {
  const { base, root, home } = tempRoot('epcopy', 'P')
  const local = win32.join(root, 'plus')
  const link = win32.join(home, 'profiles/cua-mcp/node_modules/dsh-cua-plus')
  const symlink = fs.symlinkSync
  t.mock.method(fs, 'symlinkSync', (source, dest, type) => {
    // Reject even an attempted external link before it can be created.
    assert.deepEqual([source, dest, type], [local, link, 'junction'])
    assert.ok(fs.lstatSync(local).isDirectory())
    symlink(source, dest, type)
  })
  try {
    const { patch } = prepareLinkedPlusHome(root, home)
    assert.equal(fs.realpathSync(link), fs.realpathSync(local))
    assert.ok(fs.lstatSync(patch).isFile())
    assert.ok(!fs.existsSync(win32.join(local, 'scripts')))
  } finally {
    cleanupPlusHome({ base, root, home })
  }
  assert.equal(fs.existsSync(base), false)
})
