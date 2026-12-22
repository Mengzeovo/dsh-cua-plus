import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual as equal } from 'node:util'
import { selectWindow } from '../../harness/programs.mjs'

// Each row: public operation, exact independent messages, outstanding inputs, result, peer notice.
// The same actor keeps the same window throughout. An error is a final cleanup, not another up call.
const firstMatrix = [
  ['watch'], ['f9:down', '', '', false], ['f8:down', 'origin:f8:down', 'f8', true, true],
  ['watchKeyUp'], ['f8:up', '', 'f8', false], ['enter:down', 'origin:enter:down', 'f8 enter', true, true],
  ['enter:up', 'origin:enter:up', 'f8'], ['error', 'origin:f8:up'],
  ['origin', 'origin:move:0'], ['watchButton'], ['left:down', '', '', false],
  ['outside', 'outside:move:0', '', true, true], ['left:down', 'outside:left:down:1', 'left'],
  ['watchButtonUp'], ['left:up', '', 'left', false], ['origin', 'outside:move:1', 'left', true, true],
  ['error', 'outside:left:up:0'], ['origin', 'origin:move:0'],
  ['f8:down', 'origin:f8:down', 'f8'], ['double', 'origin:middle:down:16', 'f8 middle'],
  ['error', 'origin:f8:up'], ['inspect'], ['error'], ['inspect'],
  ['f8:down', 'origin:f8:down', 'f8'], ['right:down', 'origin:right:down:2', 'f8 right'],
  ['watchGone'], ['right:up', 'Retiring Retired', 'f8', 'WINDOW_CHANGED'],
  ['f8:up', '', '', 'WINDOW_CHANGED'], ['outside', 'outside:move:0', '', true, true],
  ['error'], ['inspect'],
  ['outside', 'outside:move:0'], ['middle:down', 'outside:middle:down:16', 'middle'], ['middle:up', 'outside:middle:up:0'],
  ['error'], ['inspect'],
]
const plan = [...firstMatrix.slice(0, -2), ['right:down', 'Retiring Retired', '', 'WINDOW_CHANGED'], ['error'], ['inspect']]
const matrixFor = build => build?.probe?.['bench/rc4/dispatch/Boundary.cs'] ===
  'c42ac096347b6266bac656d0cceeff199dddc0eb0279046a0e8b95364d0df702' ? firstMatrix : plan
const business = [['enter:down', 'origin:enter:down', 'enter'], ['enter:up', 'origin:enter:up'],
  ['ignored'], ['submit', 'Click'], ['submitted']]
const watches = plan.map(([op]) => op).filter(op => op.startsWith('watch'))
export const imageNames = ['before', 'after', ...watches]
export const businessSamples = 7 + business.length
const minimal = build => build?.driverRevision === '820cfdf4110fd766e74f19edeef2b003b406e516'
export const framesFor = build => minimal(build) ? imageNames.slice(0, 3) : imageNames
export const samplesFor = build => [false, false, false, false, false, true, true,
  ...Array(minimal(build) ? 4 : matrixFor(build).length).fill(true), true, false, false, false, false]
const first = raw => JSON.parse(raw.split('\n')[0])
const keys = ['f8', 'f9', 'enter']

export async function run({ cua, fixture, recheck, withPeer, p, app, receipt }) {
  const { pid, events, title } = fixture
  const trace = join(dirname(receipt.provider.server.path), 'dispatch.jsonl')
  const load = () => readFileSync(trace, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  async function step(op, peer) {
    await recheck(pid)
    const s = { op, before: events.length }
    p.steps.push(s)
    const call = async code => (await cua.run(code, 'Dispatch: ' + op)).text
    if (op.startsWith('watch')) {
      const shot = await peer.run('inspect(fx.app.appHandle); inspect(await fx.win.getScreenshot())', 'Observe before refused input')
      s.raw = shot.text
      const images = shot.content.filter(c => c.type === 'image')
      assert.equal(images.length, 1)
      receipt.images[op] = images[0].data
    } else if (op === 'error') {
      try { await call(`throw new Error('rc4_dispatch_cleanup')`) } catch (e) { s.raw = e.message }
      assert.match(s.raw, /Error: rc4_dispatch_cleanup\b/)
    } else if (op === 'inspect') s.raw = await call('inspect(fx.app.appHandle)')
    else if (op === 'ignored' || op === 'submitted') s.raw = await call('fx.tree = await fx.win.getAccessibilityTree(); inspect(fx.tree)')
    else if (op === 'double') {
      // Two intentional presses in the same double-click interval. The first must not seed the second.
      s.raw = await call(`inspect(JSON.stringify([await fx.win.toggleMouse('middle','down'), await fx.win.toggleMouse('middle','down')]))`)
    } else {
      const [kind, direction] = op.split(':')
      const method = keys.includes(kind) ? 'sendKeyEvent' : 'toggleMouse'
      const action = direction ? `${method}('${kind}', '${direction}')`
        : `${op === 'submit' ? 'invoke' : 'mouseMove'}(fx.findControl(await fx.win.getAccessibilityTree(), { automationId: '${op}' }))`
      s.raw = await call([
        `try { inspect(JSON.stringify(await fx.win.${action})) }`,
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
    if (peer) s.end = load().length
  }
  if (receipt.feature === 'dispatch-business') {
    for (const [op] of business) await step(op)
    return
  }
  await withPeer(pid, async peer => {
    await recheck(pid)
    p.peer = first((await peer.run(selectWindow({ app, title }), 'Select same pads independently')).text)
    assert.equal(p.peer.windowId, p.window.windowId)
    for (const [op] of plan) await step(op, peer)
  })
  p.trace = load()
}

function evaluateMinimal(p) {
  const [origin, outside, shown, ...messages] = p.events
  const [own, watch, down, denied, next, accepted] = p.trace
  assert.equal(own.method, 'screenshot')
  assert.equal(watch.method, 'screenshot')
  assert.notEqual(own.observer, watch.observer)
  assert.equal(denied.observer, watch.observer)
  assert.equal(denied.actor, own.observer)
  assert.equal(down.valid, true)
  assert.equal(down.recipient, origin.hwnd)
  assert.deepEqual([down.message, down.flags, down.refused, down.posted], [256, 120, true, false])
  assert.equal(next.posted, true)
  assert.deepEqual(messages.map(e => [e.hwnd, e.value]), [[origin.hwnd, 'f8:down'], [origin.hwnd, 'f8:up']])
  return { dispatched: first(p.steps[0].raw).dispatched === false && denied.result.dispatched === false,
    holds: !p.steps[0].raw.includes('still held'), quiet: denied.notices.length === 0,
    trigger: accepted.notices.length === 1 && accepted.notices[0].source === 'agent' }
}

function held(raw, id) {
  const rows = [...raw.matchAll(/^- (?:Key "([^"]+)"|Mouse (left|middle|right)), appHandle "([^"]+)", windowId "([^"]+)" \(window input\)\./gm)]
  assert.equal(rows.length > 0, raw.includes('CUA inputs are still held:'))
  assert.ok(rows.every(r => r[4] === id))
  return rows.map(r => r[1] ?? r[2]).join(' ')
}

export function evaluate(p, feature, build) {
  if (minimal(build)) return evaluateMinimal(p)
  const plain = feature === 'dispatch-business'
  const script = plain ? business : matrixFor(build)
  const id = p.window.windowId
  assert.match(p.title, /^dsh-cua dispatch [a-f0-9]{6}$/)
  assert.equal(p.window.title, p.title)
  const [a, b, shown] = p.events
  assert.deepEqual(p.events.slice(0, 3).map(e => e.via), ['Control','Control','Shown'])
  assert.deepEqual([a.field,b.field,shown.hwnd], ['origin','outside',id])
  assert.notEqual(a.hwnd, b.hwnd)
  assert.ok(p.tree.includes(p.title) && p.tree.includes('Submitted 0'))
  const owner = plain ? undefined : p.steps.find(s => s.op === 'inspect').raw.split('\n')[0]
  if (owner) {
    assert.ok(p.steps.filter(s => s.op === 'inspect').every(s => s.raw.split('\n')[0] === owner))
    for (const { raw } of p.steps) for (const m of raw.matchAll(/appHandle "([^"]+)"/g)) assert.equal(m[1], owner)
  }
  const receiver = { origin: a, outside: b }
  for (const [i, e] of p.events.entries()) {
    assert.equal(e.seq, i + 1)
    assert.equal(e.window, id)
    assert.equal(e.pointer, a.pointer)
    if (receiver[e.field]) assert.equal(e.hwnd, receiver[e.field].hwnd)
    if (e.via === 'Retired') assert.equal(e.hwnd, id)
    if (e.via === 'Click') {
      assert.deepEqual([e.field, e.value], ['submit', '1'])
      assert.ok(p.tree.includes(`[42/${e.hwnd}] Button `))
    }
  }
  assert.deepEqual(p.steps.map(s => s.op), script.map(row => row[0]))
  assert.equal(p.steps[0].before, 3)
  const verdict = { receipts: true, holds: true, messages: true }
  let actor, observer, handle, cursor = 1, point
  if (!plain) {
    assert.deepEqual(p.peer, p.window)
    assert.equal(p.trace[0].method, 'screenshot')
    actor = p.trace[0].observer
    Object.assign(verdict, { quiet: true, trigger: true, cleanup: true, expired: true, double: true })
  }
  for (const [i, [op, expected = '', holds = '', result = true, hit = false]] of script.entries()) {
    const s = p.steps[i]
    const end = p.steps[i + 1]?.before ?? p.events.length
    assert.ok(Number.isSafeInteger(s.before) && s.before <= end && end <= p.events.length)
    const received = p.events.slice(s.before, end)
    const messages = received.map(e => e.via === 'Mouse' ? `${e.field}:${e.value}:${e.mask}` :
      e.via === 'Key' ? `${e.field}:${e.value}` : e.via)
    verdict.messages &&= messages.join(' ') === expected
    if (op.startsWith('watch')) {
      const shot = p.trace[cursor++]
      assert.equal(shot.method, 'screenshot')
      assert.equal(s.end, cursor)
      observer ??= shot.observer
      handle ??= s.raw.split('\n')[0]
      assert.equal(shot.observer, observer)
      assert.notEqual(actor, observer)
      assert.equal(s.raw.split('\n')[0], handle)
      continue
    }
    if (op === 'error') assert.match(s.raw, /Error: rc4_dispatch_cleanup\b/)
    else {
      verdict.holds &&= held(s.raw, id) === holds
      if (op === 'ignored' || op === 'submitted') {
        assert.ok(s.raw.includes(p.title))
        verdict.business = (verdict.business ?? true) && s.raw.includes(op === 'ignored' ? 'Submitted 0' : 'Submitted 1')
        continue
      }
      if (op !== 'inspect') {
        const action = first(s.raw)
        if (op === 'double') verdict.double &&= equal(action.map(r => r.dispatched), [false, true])
        else if (typeof result === 'string') verdict.expired &&= action.error === result
        else verdict.receipts &&= action.dispatched === result && action.foregroundChanged !== true
        if (receiver[op]) {
          point = receiver[op]
          verdict.receipts &&= action.hoverRoute === 'window-message' && action.systemPointerMoved === false
        }
      }
    }
    if (plain) continue
    assert.ok(Number.isSafeInteger(s.end) && s.end >= cursor && s.end <= p.trace.length)
    const frames = p.trace.slice(cursor, s.end)
    cursor = s.end
    const posts = frames.filter(e => e.message)
    const calls = frames.filter(e => e.method)
    const notice = [{ appHandle: handle, windowId: id, source: 'agent' }]
    for (const call of calls) {
      assert.equal(call.actor, actor)
      assert.equal(call.observer, observer)
      if (hit) verdict.trigger &&= equal(call.notices, notice)
      else verdict.quiet &&= equal(call.notices, [])
    }
    const delivered = received.filter(e => e.via === 'Key' || e.via === 'Mouse')
    verdict.messages &&= equal(posts.filter(e => e.posted).map(e => e.recipient), delivered.map(e => e.hwnd))
    for (const e of delivered.filter(e => e.via === 'Mouse')) {
      verdict.messages &&= e.x === point.x + 80 && e.y === point.y + 46
    }
    for (const post of posts) {
      assert.equal(post.entered, true)
      // On old builds a key up may be misrouted to a *different*, live HWND.
      // That remains a product failure below, not a malformed right-button probe.
      assert.equal(post.valid, !(op.startsWith('right:') && result === 'WINDOW_CHANGED'))
      assert.equal(post.refused, !post.posted)
    }
    if (op === 'error') {
      const releases = calls.flatMap(c => c.result.map(r => {
        assert.deepEqual([r.appHandle, r.windowId, r.mode], [owner, id, 'window'])
        return r.key ?? r.button
      }))
      const expectedUps = expected ? [expected.split(':')[1]] : []
      verdict.cleanup &&= calls.every(c => c.method === 'releaseHeldInputs') && equal(releases, expectedUps)
      const attempts = expectedUps[0] === 'left' ? [[514,b.hwnd,true]] : expectedUps.length ? [[257,a.hwnd,true]] : []
      if (script[i - 1][0] === 'double') attempts.unshift([520,a.hwnd,false])
      verdict.cleanup &&= equal(posts.map(e => [e.message,e.recipient,e.posted]), attempts)
    } else if (op === 'inspect') assert.deepEqual(frames, [])
    else if (op === 'double') {
      assert.equal(posts.length, 2)
      assert.ok(posts.every(e => e.doubles && e.recipient === a.hwnd))
      assert.ok(posts[1].tick >= posts[0].tick && posts[1].tick - posts[0].tick < posts[0].interval, 'outside double click interval')
      verdict.double &&= equal(posts.map(e => [e.message,e.posted]), [[519,false],[519,true]]) &&
        equal(calls.map(e => e.result.dispatched), [false,true])
    } else {
      const [kind, dir] = op.split(':')
      const key = keys.includes(kind)
      const call = calls[0]
      assert.equal(calls.length, 1)
      assert.equal(call.method, key ? 'sendKeyEvent' : dir ? 'toggleMouse' : 'mouseMove')
      if (typeof result === 'string') {
        verdict.expired &&= call.error === result && call.result === null
        if (kind === 'right') {
          assert.equal(posts.length, 1)
          const target = dir === 'up' ? a : b
          assert.deepEqual(received.map(e => e.value), [target.field, target.field])
          assert.deepEqual([posts[0].message, posts[0].recipient, posts[0].refused], [dir === 'up' ? 517 : 516,target.hwnd,true])
        } else verdict.expired &&= posts.length === 0
      } else {
        verdict.receipts &&= call.result?.dispatched === result
        // A stale capture can block the first move after expiry. This is a product failure,
        // not corrupt evidence: still check the following cleanup and fresh hit-test.
        if (!posts.length && op === 'outside' && call.error === 'WINDOW_CHANGED') {
          verdict.expired = false
          continue
        }
        assert.equal(posts.length, 1)
        const post = posts[0]
        assert.equal(post.refused, !result)
        if (key) {
          assert.equal(post.message, dir === 'down' ? 256 : 257)
          assert.equal(post.flags, { f8:119, f9:120, enter:13 }[kind])
          assert.equal(post.data & (1 << 24), 0)
          assert.equal(post.recipient, a.hwnd)
        } else if (dir) {
          assert.equal(post.message, { left:513, right:516, middle:519 }[kind] + Number(dir === 'up'))
          assert.equal(post.recipient, point.hwnd)
        }
      }
    }
  }
  if (!plain) assert.equal(cursor, p.trace.length)
  verdict.holds &&= held(p.initial, id) === '' && held(p.final, id) === ''
  return verdict
}
