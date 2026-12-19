import assert from 'node:assert/strict'
import { isDeepStrictEqual as equal } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { selectWindow } from '../../harness/programs.mjs'

// Client, operation, exact receiver messages (including button mask), outstanding debt in dispatch order.
// The second client keeps its own button and key while the first fails, resets, and cancels.
const plan = [
  ['owner', 'identify'], ['peer', 'identify'],
  ['peer', 'origin', 'origin:move:0'], ['peer', 'right:down', 'origin:right:down:2', 'right'],
  ['peer', 'f8:down', 'origin:f8:down', 'right f8'],
  ['owner', 'origin', 'origin:move:0'], ['owner', 'other', 'other:move:0'],
  ['owner', 'f9:down', 'origin:f9:down', 'f9'],
  ['owner', 'left:down', 'origin:left:down:1', 'f9 left'],
  ['owner', 'other:up', '', 'f9 left', 'INPUT_NOT_HELD'],
  ['peer', 'left:up', '', 'right f8', 'INPUT_NOT_HELD'],
  ['owner', 'enter:down', 'origin:enter:down', 'f9 left enter'],
  ['owner', 'middle:down', 'origin:middle:down:17', 'f9 left enter middle'],
  ['owner', 'kp_enter:down', 'origin:kp_enter:down', 'f9 left enter middle kp_enter'],
  ['owner', 'middle:up', 'origin:middle:up:1', 'f9 left enter kp_enter'],
  ['owner', 'error', 'origin:kp_enter:up origin:enter:up origin:left:up:0 origin:f9:up'],
  ['owner', 'error'], ['owner', 'inspect'], ['peer', 'inspect', '', 'right f8'],
  ['owner', 'f9:down', 'origin:f9:down', 'f9'],
  ['owner', 'left:down', 'origin:left:down:1', 'f9 left'],
  ['owner', 'cancel', 'origin:middle:down:17 origin:middle:up:1 origin:left:up:0 origin:f9:up'],
  ['owner', 'inspect'], ['owner', 'select'], ['peer', 'inspect', '', 'right f8'],
  ['owner', 'origin', 'origin:move:0'], ['owner', 'left:down', 'origin:left:down:1', 'left'],
  ['owner', 'f9:down', 'origin:f9:down', 'left f9'],
  ['owner', 'other', 'other:move:0', 'left f9'],
  ['owner', 'other:down', 'other:left:down:1', 'left f9 other'],
  ['owner', 'reset', 'other:left:up:0 origin:f9:up origin:left:up:0'], ['owner', 'reset'],
  ['owner', 'inspect'], ['owner', 'select'], ['peer', 'inspect', '', 'right f8'],
  ['owner', 'outside', 'outside:move:0'], ['owner', 'f9:down', 'origin:f9:down', 'f9'],
  ['owner', 'left:down', 'outside:left:down:1', 'f9 left'],
  ['owner', 'middle:down', 'outside:middle:down:17', 'f9 left middle'],
  ['owner', 'rebuild', 'outside:rebuilt', 'f9 left middle'],
  ['owner', 'left:up', '', 'f9 middle', 'WINDOW_CHANGED'],
  ['owner', 'error', 'origin:f9:up'], ['owner', 'inspect'],
  ['owner', 'origin', 'origin:move:0'], ['owner', 'left:down', 'origin:left:down:1', 'left'],
  ['owner', 'f9:down', 'rebuild:f9:down', 'left f9'], ['peer', 'inspect', '', 'right f8'],
  ['peer', 'disconnect', 'origin:f8:up origin:right:up:0'],
  ['owner', 'inspect', '', 'left f9'], ['owner', 'left:up', 'origin:left:up:0', 'f9'],
  ['owner', 'f9:up', 'rebuild:f9:up'], ['owner', 'error'], ['owner', 'inspect'],
  ['owner', 'right:down', 'origin:right:down:2', 'right'], ['owner', 'right:up', 'origin:right:up:0'],
]

const disconnect = plan.findIndex(([, op]) => op === 'disconnect')
export const mixedSamples = [
  false, false, false, false, false, // initial, select, tree, screenshot, before peer
  true, true, // peer capabilities, selection
  ...plan.slice(0, disconnect).map(() => true), true, true, // cancellation barrier + before close
  false, ...plan.slice(disconnect + 1).map(() => false), false, false, false,
]
const first = text => JSON.parse(text.split('\n')[0])
const words = text => text ? text.split(' ') : []

export async function runMixed({ cua, fixture, recheck, withPeer, p, app }) {
  const { pid, events, title } = fixture
  const sibling = events.find(e => e.via === 'Sibling')
  const select = selectWindow({ app, title })
  const identify = [
    `const sibling = (await fx.app.getWindows()).find(w => w.title === ${JSON.stringify(sibling.value)})`,
    'fx.other = await fx.app.getWindow(sibling.windowId)',
    'inspect(JSON.stringify({ app: fx.app.appHandle, window: fx.win.windowId, other: fx.other.windowId }))',
  ].join('\n')
  async function step([who, op], client) {
    await recheck(pid)
    const s = { who, op, before: events.length }
    p.steps.push(s)
    const run = async code => (await client.run(code, 'Mixed input: ' + op)).text
    if (op === 'identify') s.raw = await run(identify)
    else if (op === 'select') s.raw = await run(select + '\n' + identify)
    else if (op === 'inspect') s.raw = await run('inspect(JSON.stringify(typeof globalThis.fx))')
    else if (op === 'error') {
      try { await run(`throw new Error('rc4_mixed_failure')`) } catch (e) { s.raw = e.message }
      assert.match(s.raw, /Error: rc4_mixed_failure\b/)
    } else if (op === 'reset') {
      s.raw = await client.reset()
      assert.match(s.raw, /^Program environment cleared:/)
    } else if (op === 'cancel') {
      const code = `await fx.win.toggleMouse('middle','down'); await new Promise(r => setTimeout(r, 30000))`
      s.cancel = await client.cancelDuringRun(code, 'Cancel after real button receipt', async () => {
        const until = Date.now() + 5000
        while (events.length === s.before && Date.now() < until) await delay(10)
        assert.equal(events[s.before]?.value, 'middle:down')
        assert.equal(events.length, s.before + 1)
      })
      // A synchronous identity sample can delay stdout event delivery; await a serialization barrier.
      await recheck(pid)
      s.barrier = await run('inspect(JSON.stringify("cancel barrier"))')
    } else {
      const [kind, dir] = op.split(':')
      const target = kind === 'other' ? 'fx.other' : 'fx.win'
      const method = ['f8', 'f9', 'enter', 'kp_enter'].includes(kind) ? 'sendKeyEvent' : 'toggleMouse'
      const call = dir ? `${target}.${method}('${kind === 'other' ? 'left' : kind}', '${dir}')`
        : `${target}.${op === 'rebuild' ? 'invoke' : 'mouseMove'}(fx.findControl(await ${target}.getAccessibilityTree(), { automationId: '${op}' }))`
      s.raw = await run([
        `try { inspect(JSON.stringify(await ${call})) }`,
        `catch (e) {`,
        `  const error = e.code ?? /(?:INPUT_NOT_HELD|WINDOW_CHANGED)/.exec(e.message)?.[0]`,
        `  if (!['INPUT_NOT_HELD', 'WINDOW_CHANGED'].includes(error)) throw e`,
        `  inspect(JSON.stringify({ error }))`,
        `}`,
      ].join('\n'))
      const result = first(s.raw)
      assert.notEqual(result.foregroundChanged, true)
      assert.notEqual(result.systemPointerMoved, true)
    }
    s.finished = Date.now()
  }
  await withPeer(pid, async peer => {
    await recheck(pid)
    p.peer = first((await peer.run(select, 'Select same pads from independent connection')).text)
    assert.equal(p.peer.windowId, p.window.windowId)
    for (const row of plan.slice(0, disconnect)) await step(row, row[0] === 'peer' ? peer : cua)
    p.steps.push({ who: 'peer', op: 'disconnect', before: events.length })
  })
  for (const row of plan.slice(disconnect + 1)) await step(row, cua)
}

function reminder(text, app, id, other) {
  const rows = [...text.matchAll(/^- (?:Key "([^"]+)"|Mouse (left|middle|right)), appHandle "([^"]+)", windowId "([^"]+)" \(window input\)\./gm)]
  assert.equal(rows.length > 0, text.includes('CUA inputs are still held:'))
  assert.ok(rows.every(m => m[3] === app && [id, other].includes(m[4])))
  return rows.map(m => m[4] === id ? m[1] ?? m[2] : m[2] === 'left' ? 'other' : 'unexpected')
}

export function evaluateMixed(p) {
  const { events, steps, close } = p
  assert.match(p.title, /^dsh-cua mixed [a-f0-9]{6}$/)
  const id = p.window.windowId
  assert.equal(p.peer.windowId, id)
  assert.equal(p.window.title, p.title)
  assert.equal(p.peer.title, p.title)
  const [other, origin, outside, shown] = events
  assert.ok(p.tree.startsWith(`- [42/${id}] Window `) && p.tree.includes(p.title))
  assert.equal(origin.field, 'origin')
  assert.equal(outside.field, 'outside')
  assert.notEqual(origin.hwnd, outside.hwnd)
  assert.ok(other.value.startsWith('Peer ') && other.value.endsWith(p.title.slice(-6)))
  assert.deepEqual(events.slice(0, 4).map(e => e.via), ['Sibling', 'Control', 'Control', 'Shown'])
  assert.notEqual(other.window, id)
  assert.equal(shown.hwnd, id)
  assert.equal(steps[0].before, 4)
  assert.deepEqual(steps.map(s => [s.who, s.op]), plan.map(row => row.slice(0, 2)))
  const clients = {}
  const verdict = { ownership: true, messages: true, reminders: true, error: true, cancel: true, reset: true,
    disconnect: true, invalid: true, reuse: true }
  // UIA Invoke puts focus on the rebuild button. Fresh keyboard downs now belong there.
  const hwnd = /\[42\/(\d+)\] Button .*automationId="rebuild"/.exec(p.tree)?.[1]
  assert.ok(hwnd)
  const byName = { origin, outside, other, rebuild: { hwnd, window: id } }
  for (const [i, e] of events.entries()) {
    assert.equal(e.seq, i + 1)
    assert.equal(e.pointer, origin.pointer)
    if (e.via === 'Rebuilt') {
      assert.notEqual(e.hwnd, outside.hwnd)
      assert.equal(e.window, id)
      byName.outside = e
    } else if (e.via === 'Key' || e.via === 'Mouse') {
      assert.equal(e.hwnd, byName[e.field]?.hwnd)
      assert.equal(e.window, byName[e.field]?.window)
      if (e.via === 'Mouse') {
        assert.equal(e.x, byName[e.field].x + 80)
        assert.equal(e.y, byName[e.field].y + 46)
      }
    }
  }
  for (const [i, [who, op, messages, holds, rejection]] of plan.entries()) {
    const s = steps[i]
    const end = steps[i + 1]?.before ?? events.length
    assert.ok(Number.isInteger(s.before) && s.before <= end && end <= events.length)
    const received = events.slice(s.before, end)
    const actual = received.map(e => e.via === 'Rebuilt' ? 'outside:rebuilt' :
      `${e.field}:${e.value}` + (e.via === 'Mouse' ? ':' + e.mask : ''))
    const expected = words(messages)
    // Check each receiver independently. The native callback test proves cross-window dispatch order.
    const group = values => ['origin', 'outside', 'other', 'rebuild'].map(name => values.filter(v => v.startsWith(name + ':')))
    const matched = actual.length === expected.length && equal(group(actual), group(expected))
    verdict.messages &&= matched
    if (op === 'identify') {
      const handle = first(s.raw)
      assert.equal(handle.window, id)
      assert.equal(handle.other, other.window)
      assert.ok(handle.app)
      clients[who] = handle.app
    } else if (op === 'select') {
      assert.equal(first(s.raw).windowId, id)
      const selection = JSON.parse(s.raw.split('\n')[1])
      assert.equal(selection.other, other.window)
      clients[who] = selection.app
    } else if (op === 'cancel') {
      const { requestId, started, sent } = s.cancel
      assert.ok(Number.isSafeInteger(requestId) && requestId > 0)
      assert.equal(first(s.barrier), 'cancel barrier')
      assert.deepEqual(reminder(s.barrier, clients[who], id, other.window), [])
      verdict.cancel &&= matched && started <= received[0].at && received[0].at <= sent && received[1].at >= sent &&
        s.finished - started < 30000 && received.at(-1).at <= s.finished
      continue
    } else if (op === 'disconnect') {
      verdict.disconnect &&= matched && close.forced === false && close.code === 0 && close.finished >= close.started &&
        received[0].at >= close.started && received.at(-1).at - close.started <= 60000
      continue
    } else if (op === 'error') {
      verdict.error &&= matched && /Error: rc4_mixed_failure\b/.test(s.raw)
      continue
    } else if (op === 'reset') {
      verdict.reset &&= matched && s.raw.startsWith('Program environment cleared:')
    } else if (op === 'inspect') {
      if (steps[i - 1].op === 'reset') verdict.reset &&= first(s.raw) === 'undefined'
    } else {
      const action = first(s.raw)
      assert.notEqual(action.foregroundChanged, true)
      if (rejection === 'WINDOW_CHANGED') verdict.invalid &&= matched && action.error === rejection
      else if (rejection) verdict.ownership &&= matched && action.error === rejection
      else {
        assert.equal(action.dispatched, true)
        if (!op.includes(':') && op !== 'rebuild') assert.ok(action.hoverRoute === 'window-message' && action.systemPointerMoved === false)
      }
    }
    const holdsMatch = equal(reminder(s.raw, clients[who], id, other.window), words(holds))
    verdict.reminders &&= holdsMatch
    if (i > disconnect) verdict.reuse &&= matched
  }
  assert.notEqual(first(steps[0].raw).app, clients.peer)
  verdict.finalEmpty = !reminder(p.final, clients.owner, id, other.window).length
  return verdict
}
