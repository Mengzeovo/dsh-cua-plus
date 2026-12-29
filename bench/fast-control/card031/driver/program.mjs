import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { unsafeCaption } from '../../../../fast-control/forms/safety.mjs'

function checkIdentity(taskId, windowId) {
  assert.match(taskId, /^[a-zA-Z0-9_-]{1,64}$/)
  assert.ok(!unsafeCaption(taskId))
  assert.match(windowId, /^[1-9][0-9]{0,19}$/)
}

// Same explicit setup on both sides, before the timed business call. No task state is read here.
export function bindingCall({ taskId, appId, windowId }) {
  assert.ok(typeof appId === 'string' && appId.trim())
  checkIdentity(taskId, windowId)
  const code = `await (${bind})(${JSON.stringify({ taskId, appId, windowId })})`
  return { id: randomUUID(), name: 'cua_run_code', arguments: JSON.stringify({ code, description: 'Bind the authorized Card031 window' }) }
}

async function bind({ taskId, appId, windowId }) {
  if (globalThis.card031) throw new Error('ALREADY_BOUND')
  const caps = await cua.getCapabilities()
  if (caps.platform !== 'windows' || caps.sessionLocked !== false || caps.systemInput !== false) throw new Error('BAD_SESSION')
  const found = (await cua.listApps()).filter(a => a.id === appId && a.isRunning === true)
  if (found.length !== 1) throw new Error('NOT_RUNNING')
  const app = await cua.getApp(found[0].id)
  const visible = (await app.getWindows()).filter(w => w.isOnScreen !== false)
  if (visible.length !== 1 || visible[0].windowId !== windowId || visible[0].isOnScreen !== true ||
    visible[0].title !== 'Card031-' + taskId) throw new Error('WRONG_TARGET')
  const win = await app.getWindow(visible[0].windowId)
  if (win.windowId !== windowId || typeof app.appHandle !== 'string' || !app.appHandle.trim() ||
      app.appHandle.length > 256) throw new Error('WRONG_BINDING')
  globalThis.card031 = { app, win }
  inspect({ taskId, appId, appHandle: app.appHandle, windowId: win.windowId })
}

// Both sides use the dedicated registry. Authorization and binding precede this one business call.
export function formArgs({ taskId, appHandle, windowId, scenario }) {
  assert.ok(['clear', 'delayed'].includes(scenario))
  checkIdentity(taskId, windowId)
  assert.ok(typeof appHandle === 'string' && appHandle.trim() && appHandle.length <= 256)
  return { enabled: true, taskId, appHandle, windowId, timeoutMs: 6000,
    field: '编号', value: 'R031-01-' + taskId, extraFields: [
      { field: '备注', value: 'N031-02-' + taskId }, { field: '标题', value: 'T031-03-' + taskId },
    ], confirm: '确认', receipt: 'OK-R031-' + taskId }
}

export function cardCall(side, target) {
  const args = formArgs(target), { scenario } = target
  const id = randomUUID()
  if (side === 'P') return { id, name: 'cua_fast_form', arguments: JSON.stringify(args) }
  assert.equal(side, 'S')
  const code = `await (${stock})(globalThis.card031, ${JSON.stringify(args)}, ${JSON.stringify(scenario)}, ${cardReader})`
  return { id, name: 'cua_run_code', arguments: JSON.stringify({ code, description: 'Complete one authorized Card031 form' }) }
}

// Self-contained for the stock persistent runtime. No Plus code or native shortcuts on S.
async function stock({ app, win }, args, scenario, reader) {
  const deadline = performance.now() + args.timeoutMs
  const read = reader(args, scenario)
  let reads = 0
  function check() {
    if (performance.now() >= deadline) throw new Error('TIMEOUT')
    if (win.windowId !== args.windowId || app.appHandle !== args.appHandle) throw new Error('WRONG_TARGET')
  }
  async function observe(writes) {
    check()
    if (++reads > 80) throw new Error('OBSERVATION_LIMIT')
    const tree = await win.getAccessibilityTree({ showDiff: false, maxElements: 256, maxDepth: 16 })
    check()
    return read(tree, writes)
  }
  async function wait(frame, writes, ready) {
    const tick = performance.now() + 100
    for (let n = 0; !ready(frame); n++) {
      const ms = n === 0 ? 50 : n === 1 ? Math.max(0, tick - performance.now()) : 100
      await new Promise(resolve => setTimeout(resolve, ms))
      frame = await observe(writes)
    }
    return frame
  }
  let frame = await wait(await observe(0), 0, view => view.fields.标题 !== null)
  for (const [i, field] of [args, ...args.extraFields].entries()) {
    check()
    const sent = await win.setValue(frame.ids[field.field], field.value)
    if (sent?.dispatched !== true) throw new Error('UNCONFIRMED_WRITE')
    frame = await observe(i + 1)
  }
  check()
  const sent = await win.invoke(frame.ids[args.confirm])
  // The stock helper acknowledges dispatch only. Verify the result by reading this card, never by resubmitting.
  if (sent?.dispatched !== true) throw new Error('UNCONFIRMED_INVOKE')
  await wait(await observe(4), 4, view => view.receipt === args.receipt)
}

// Strict subset of AccessibilityText.Format for this one, borderless fixture. Never infer a writable value.
export function cardReader(args, scenario) {
  const bound = new Map()
  const edits = [args, ...args.extraFields]
  const labels = edits.map(c => c.field)
  let reads = 0
  function require(ok) { if (!ok) throw new Error('INVALID_FRAME') }
  return (tree, writes) => {
    if (++reads > 80) throw new Error('OBSERVATION_LIMIT')
    const fields = { 编号: null, 备注: null, 标题: null }, ids = {}, seen = new Set()
    let receipt = null
    for (const row of tree.trim().split(/\r?\n/)) {
      const m = /^\s*- \[([0-9/-]+)\] (\w+)((?: (?:focused|(?:selected|expanded|valueWritable|selectionWritable)=\w+))*)(?: ("(?:[^"\\]|\\.)*"))?(?: = ("(?:[^"\\]|\\.)*"))?(?= |$)/.exec(row)
      require(m && !seen.has(m[1]))
      const [, id, role, flags, quoted, value] = m
      const name = quoted ? JSON.parse(quoted) : ''
      const suffix = row.slice(m[0].length)
      require(/^(?: automationId="(?:[^"\\]|\\.)*")?(?: selection=(?:\[\d+,\d+\]|unavailable))?(?: selectedText="(?:[^"\\]|\\.)*")?(?: patterns=\[.*\])?$/.test(suffix))
      if (!seen.size) require(role === 'Window' && name === 'Card031-' + args.taskId)
      else if (role === 'Text') {
        if (name === args.receipt) { require(writes === 4 && !receipt); receipt = name }
        else require(!name || labels.includes(name) || name === 'ready' || name === '就绪')
      } else {
        require(!Object.hasOwn(ids, name) && (!bound.has(name) || bound.get(name) === id))
        if (role === 'Edit') {
          require(labels.includes(name) && flags.match(/valueWritable=\w+/g)?.join() === 'valueWritable=true' && value)
          fields[name] = JSON.parse(value)
        } else require(role === 'Button' && name === args.confirm)
        ids[name] = id; bound.set(name, id)
      }
      seen.add(id)
    }
    require(ids[args.confirm])
    if (scenario === 'delayed' && reads === 1) require(fields.标题 === null)
    for (const [i, edit] of edits.entries()) {
      if (i === 2 && scenario === 'delayed' && !writes && !bound.has(edit.field)) continue
      require(fields[edit.field] === (i < writes ? edit.value : ''))
    }
    return { fields, receipt, ids }
  }
}
