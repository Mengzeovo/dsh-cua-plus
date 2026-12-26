// Test-only caller of the public tool. No candidate patches, action dispatch, or policy overrides.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { checkFocusPrefix, focusValue } from '../lab/focus-verdict.mjs'
import { textTarget05 } from '../lab/guard05-contract.mjs'

export const features = ['form', 'delayed', 'missing-receipt']
export function command(id) {
  assert.match(id, /^rc4-[0-9a-f]{8}-[0-9a-f]{4}$/)
  return { description: 'Run one authorized cua_fast_form ' + id, code: [
    'await (async () => {',
    'const b = globalThis.lab031B;',
    "await tools.cua({method:'getState',params:{appHandle:b.app.appHandle,windowId:b.win.windowId,showDiff:false}});",
    `inspect("observed:${id}");`,
    '})();',
  ].join('\n') }
}

export function installRequest(ctx) {
  const root = dirname(process.execPath), id = basename(root), expected = command(id)
  const file = name => join(root, 'form-' + name)
  const json = path => JSON.parse(readFileSync(path, 'utf8'))
  const { env } = process
  assert.equal(env.COMPUTERNAME, 'DSH-CUA-WIN11')
  assert.equal(env.DSH_CUA_ENV, 'vm')
  assert.equal(env.DSH_CUA_VARIANT, id)
  assert.equal(env.DSH_CUA_CONSENT, 'elicit')
  assert.equal(env.DSH_HOME, join(root, 'home'))
  assert.equal(env.DSH_CUA_HOME, env.DSH_HOME)
  assert.equal(env.DSH_CUA_PLUS_DIR, join(root, 'plus'))
  assert.equal(env.DSH_CUA_PATCH, join(root, 'plus/dev/cua-mcp.patch.yml'))
  assert.deepEqual(process.argv.slice(-4), ['--profile', 'cua-mcp', '--patch', env.DSH_CUA_PATCH])
  const manifest = json(join(root, 'measurement.json'))
  assert.ok(manifest.id === id && features.includes(manifest.feature))
  assert.ok(!existsSync(file('request.json')) && !existsSync(file('task.json')))
  let used = false, owner, observation, recording
  const fieldSeen = []
  ctx.on('tools/result', (exec, result) => {
    if (!owner || exec.agent !== owner || exec.name !== 'cua' || exec.arguments?.method !== 'getState') return
    const state = result.isError ? null : result.value
    if (!recording) observation = { state, root: exec.rootCallId }
    else if (state?.tree && state.truncated === false) fieldSeen.push(state.tree.includes(' "textB" = '))
  })
  ctx.on('tools/execute', async (exec, next) => {
    if (exec.name !== 'cua_run_code' || exec.arguments?.code !== expected.code) return next()
    assert.equal(used, false)
    used = true
    assert.equal(exec.arguments.description, expected.description)
    assert.match(exec.callId, /^cua-mcp-[1-9][0-9]*$/)
    owner = exec.agent
    try {
      const result = await next()
      if (result.isError) return result
      exec.signal.throwIfAborted()
      const request = json(file('request.json'))
      const { windows, appHandle, baseline } = request
      assert.ok(request.id === id && request.hostPid === process.pid && request.backendRevision === manifest.revision)
      assert.ok(observation?.root === exec.callId && observation.state?.appHandle === appHandle)
      textTarget05(observation.state, windows.B, '')
      const streams = {}
      for (const role of ['A', 'B']) {
        const lines = readFileSync(file(role + '.jsonl'), 'utf8')
        assert.ok(lines.endsWith('\n') && lines.length < 2000000)
        streams[role] = lines.trimEnd().split('\n').map(line => JSON.parse(line))
      }
      const started = Date.now()
      assert.ok(started >= request.issuedAt && started - request.issuedAt < 5000)
      checkFocusPrefix(id, windows, streams, 0, started, baseline, false, true, true)
      const value = focusValue(id)
      const args = { enabled: true, taskId: 'task-' + id, appHandle, windowId: windows.B.windowId,
        field: 'textB', value, confirm: 'submitB', receipt: 'ok-' + value, timeoutMs: 15000 }
      recording = true
      const calls = [{ id: 'form-' + id, name: 'cua_fast_form', arguments: JSON.stringify(args) }]
      const { results } = await ctx.tools.execute({ calls, agent: owner, signal: exec.signal })
      const response = results[0].result
      const task = { id, hostPid: process.pid, started, ended: Date.now(), args, fieldSeen,
        isError: !!response.isError, report: response.value }
      writeFileSync(file('task.json'), JSON.stringify(task), { flag: 'wx' })
      assert.equal(task.isError, false)
      return result
    } finally { owner = observation = undefined }
  })
}
