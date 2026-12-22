// Public window actions, exact native attempts, independently delivered messages and effects.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual as equal } from 'node:util'
import { selectWindow } from '../../harness/programs.mjs'

const chord = `pressKey('f9', ['shift'])`
const text = `typeText('abc')`
const origin = `fx.findControl(fx.tree, { automationId: 'origin' })`
const outside = `fx.findControl(fx.tree, { automationId: 'outside' })`
const click = `click(${origin}, { clickCount: 2 })`
const drag = `drag([160,520],[600,520],{relative:true})`
const path = Array(20).fill('move:1').join(' ')
const firstClick = 'move:0 left:down:1 left:up:0'
// ! refused; ~ request token cancelled immediately after a real enqueue. No retries by the driver.
const matrix = [
  ['keyFirst', chord, '!shift:down'],
  ['keyMid', chord, 'shift:down !f9:down shift:up'],
  ['keyUp', chord, 'shift:down f9:down !f9:up f9:up shift:up'],
  ['keyCleanup', chord, 'shift:down f9:down !f9:up !f9:up shift:up'],
  ['keyCancel', chord, '~shift:down shift:up'],
  ['keyAgain', chord, 'shift:down f9:down f9:up shift:up'],
  ['textFirst', text, '!97'], ['textMid', text, '97 !98'], ['textCancel', text, '~97'],
  ['origin', `mouseMove(${origin})`, 'move:0'],
  ['moveFirst', `mouseMove(${outside})`, '!move:0', 'outside'],
  ['position', `toggleMouse('middle','down')`, 'middle:down:16', 'origin', 'middle'],
  ['positionUp', `toggleMouse('middle','up')`, 'middle:up:0'],
  ['moveCancel', `mouseMove(${outside})`, '~move:0', 'outside'],
  ['newPosition', `toggleMouse('middle','down')`, 'middle:down:16', 'outside', 'middle'],
  ['newPositionUp', `toggleMouse('middle','up')`, 'middle:up:0', 'outside'],
  ['clickFirst', click, '!move:0'], ['clickMid', click, 'move:0 !left:down:1'],
  ['clickUp', click, 'move:0 left:down:1 !left:up:0 left:up:0'],
  ['clickCleanup', click, 'move:0 left:down:1 !left:up:0 !left:up:0'],
  ['clickCancel', click, 'move:0 ~left:down:1 left:up:0'],
  ['secondClick', click, `${firstClick} !left:double:1`],
  ['ctrl', `sendKeyEvent('ctrl','down')`, 'ctrl:down', 'origin', 'ctrl'],
  ['temporary', `click(${origin}, { modifiers: ['shift'] })`, 'move:12 !left:down:13', 'origin', 'ctrl'],
  ['mask', `mouseMove(${origin})`, 'move:8', 'origin', 'ctrl'],
  ['ctrlUp', `sendKeyEvent('ctrl','up')`, 'ctrl:up'],
  ['dragFirst', drag, '!move:0'], ['dragDown', drag, 'move:0 !left:down:1'],
  ['dragMid', drag, 'move:0 left:down:1 move:1 !move:1 left:up:0'],
  ['dragUp', drag, `move:0 left:down:1 ${path} !left:up:0 left:up:0`],
  ['dragCancel', drag, 'move:0 left:down:1 ~move:1 left:up:0'],
  ['dragCleanup', drag, 'move:0 left:down:1 move:1 !move:1 !left:up:0'],
  ['lastPosition', `toggleMouse('right','down')`, 'right:down:2', 'origin', 'right'],
  ['lastPositionUp', `toggleMouse('right','up')`, 'right:up:0'],
]
const normal = [
  ['shortcut', chord, 'shift:down f9:down f9:up shift:up'],
  ['text', text, '97 98 99'],
  ['ignored', `pressKey('enter')`, 'enter:down enter:up'],
  ['click', `click(${origin})`, firstClick],
  ['drag', drag, `move:0 left:down:1 ${path} left:up:0`],
  ['effects', 'getAccessibilityTree()', ''],
  ['submit', `invoke(fx.findControl(await fx.win.getAccessibilityTree(), { automationId: 'submit' }))`, '1', 'submit'],
  ['submitted', 'getAccessibilityTree()', ''],
]
const plain = feature => ['partial-normal', 'v022-normal'].includes(feature)
export const framesFor = feature => ['before', 'after', ...(plain(feature) ? [] : matrix.map(([name]) => name))]
export const normalSamples = 7 + normal.length
export const samplesFor = () => [false, false, false, false, false, true, true, ...Array(matrix.length * 2).fill(true), true, false, false, false, false]
const first = raw => JSON.parse(raw.split('\n')[0])

export async function run({ cua, fixture, recheck, withPeer, p, app, receipt }) {
  const { pid, title, events } = fixture
  const trace = join(dirname(receipt.provider.server.path), 'dispatch.jsonl')
  const load = () => readFileSync(trace, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  async function perform([op, action], peer) {
    if (peer) {
      await recheck(pid)
      const shot = await peer.run('inspect(fx.app.appHandle); inspect(await fx.win.getScreenshot())', 'Observe before ' + op)
      p.observer ??= shot.text.split('\n')[0]
      assert.equal(shot.text.split('\n')[0], p.observer)
      const images = shot.content.filter(c => c.type === 'image')
      assert.equal(images.length, 1)
      receipt.images[op] = images[0].data
    }
    await recheck(pid)
    const step = { op, before: events.length }
    p.steps.push(step)
    step.raw = (await cua.run([
      `try { inspect(JSON.stringify(await fx.win.${action})) }`,
      `catch (e) { inspect(JSON.stringify({ error: e.code, message: e.message })) }`,
    ].join('\n'), 'Window gesture: ' + op)).text
    const ack = first(step.raw)
    assert.notEqual(ack.foregroundChanged, true)
    assert.notEqual(ack.systemPointerMoved, true)
    if (peer) step.end = load().length
  }
  if (plain(receipt.feature)) {
    for (const row of normal) await perform(row)
    return
  }
  await withPeer(pid, async peer => {
    await recheck(pid)
    p.peer = first((await peer.run(selectWindow({ app, title }), 'Observe same gesture fixture')).text)
    assert.deepEqual(p.peer, p.window)
    for (const row of matrix) await perform(row, peer)
  })
  p.trace = load()
}

function token(post) {
  const { message, flags } = post
  assert.equal(post.valid, true)
  for (const value of [post.refused, post.posted, post.cancel]) assert.equal(typeof value, 'boolean')
  assert.equal(post.refused, !post.posted)
  assert.ok(!post.cancel || post.posted)
  const prefix = post.refused ? '!' : post.cancel ? '~' : ''
  if (message === 258) return prefix + flags
  if (message === 256 || message === 257) {
    assert.equal(post.data & (1 << 24), 0)
    return prefix + ({16:'shift', 17:'ctrl', 120:'f9'})[flags] + (message === 256 ? ':down' : ':up')
  }
  const name = ({512:'move',513:'left:down',514:'left:up',515:'left:double',516:'right:down',517:'right:up',519:'middle:down',520:'middle:up'})[message]
  return `${prefix}${name}:${flags}`
}

function reported(ack, call, expected, op) {
  if (op === 'moveFirst') return ack.dispatched === false && call.result?.dispatched === false && !call.error
  if (!/[!~]/.test(expected)) return ack.dispatched === true && !ack.message && (!call || call.result?.dispatched === true && !call.error)
  const error = expected.includes('~') ? 'NATIVE_CANCELLED' : 'INPUT_BLOCKED'
  return call.error === error && call.result === null && ack.dispatched === undefined &&
    (ack.error === error || ack.message?.startsWith(error + ':')) &&
    /partial/i.test(ack.message) === !expected.startsWith('!') &&
    /release failed/i.test(ack.message) === op.endsWith('Cleanup')
}

export function evaluate(p, feature, build) {
  // The first recorded matrix predates the receiver key-state sample and explicit zero-delivery wording.
  const early = ['a77ef184e1e0d9ef034a468966ffb08d03f099ff', 'fa57463df811cd5ea0d2cfa080a305c846f439b1'].includes(build?.driverRevision)
  const probe = !plain(feature)
  const plan = probe ? matrix : normal
  assert.deepEqual(p.steps.map(s => s.op), plan.map(row => row[0]))
  assert.match(p.title, /^dsh-cua gesture [a-f0-9]{6}$/)
  assert.equal(p.window.title, p.title)
  const id = p.window.windowId
  const [origin, outside, shown] = p.events
  assert.deepEqual([origin.field, outside.field, shown.hwnd], ['origin', 'outside', id])
  assert.ok(p.tree.includes(p.title) && p.tree.includes('Submitted 0') && p.tree.includes('Chords 0 Text [] Clicks 0 Drags 0'))
  assert.ok(p.events.every((e, i) => e.window === id && e.pointer === origin.pointer && e.seq === i + 1))
  assert.notEqual(origin.hwnd, outside.hwnd)
  assert.ok(p.tree.includes(`[42/${origin.hwnd}]`) && p.tree.includes(`[42/${outside.hwnd}]`))
  assert.equal(p.steps[0].before, 3)
  const results = {}
  let cursor = 1, observer, last
  if (probe) {
    assert.deepEqual(p.peer, p.window)
    assert.equal(p.trace[0].method, 'screenshot')
  }
  for (const [i, [op, action, expected, field = 'origin', held = '']] of plan.entries()) {
    const s = p.steps[i]
    const end = p.steps[i + 1]?.before ?? p.events.length
    assert.ok(Number.isSafeInteger(s.before) && s.before <= end && end <= p.events.length)
    const received = p.events.slice(s.before, end)
    const ack = first(s.raw)
    for (const e of received) {
      assert.equal(e.via, field === 'submit' ? 'Click' : action === text ? 'Char' : /^(pressKey|sendKeyEvent)/.test(action) ? 'Key' : 'Mouse')
    }
    const messages = received.map(e => e.via === 'Mouse' ? `${e.value}:${e.mask}` : e.value)
    const want = expected.split(' ').filter(t => t && !t.startsWith('!')).map(t => t.replace(/^~/, ''))
    const target = field === 'origin' ? origin : outside
    let ok = equal(messages, want) && received.every(e => e.field === field && (field === 'submit' ? e.via === 'Click' && p.tree.includes(`[42/${e.hwnd}] Button `) : e.hwnd === target.hwnd))
    if (action === 'getAccessibilityTree()') {
      results[op] = ok && typeof ack === 'string' && ack.includes(p.title) && ack.includes('Chords 1 Text [abc] Clicks 1 Drags 1') && ack.includes(op === 'effects' ? 'Submitted 0' : 'Submitted 1')
      continue
    }
    const holds = [...s.raw.matchAll(/^- (?:Key "([^"]+)"|Mouse (left|middle|right)), appHandle "[^"]+", windowId "([^"]+)" \(window input\)\./gm)]
    ok &&= holds.every(m => m[3] === id) && holds.map(m => m[1] ?? m[2]).join(' ') === held && s.raw.includes('still held') === !!held
    ok &&= !received.some(e => e.via === 'Mouse' && !Number.isInteger(e.mask)) && ack.foregroundChanged !== true && ack.systemPointerMoved !== true
    if (action.startsWith('mouseMove') && !ack.message) ok &&= ack.hoverRoute === 'window-message' && ack.systemPointerMoved === false
    let call
    if (probe) {
      const watch = p.trace[cursor++]
      observer ??= watch.observer
      assert.notEqual(p.trace[0].observer, observer)
      assert.deepEqual(watch, { method: 'screenshot', observer })
      assert.ok(Number.isInteger(s.end) && s.end > cursor && s.end <= p.trace.length)
      const posts = p.trace.slice(cursor, s.end - 1)
      call = p.trace[s.end - 1]
      cursor = s.end
      assert.deepEqual([call.method, call.actor, call.observer], [action.split('(')[0], p.trace[0].observer, observer])
      const notice = [{ appHandle: p.observer, windowId: id, source: 'agent' }]
      const attempts = posts.map(token)
      if (call.result) ok &&= equal(ack, call.result)
      if (op === 'keyMid') ok &&= posts.every(e => !e.cancel)
      ok &&= equal(attempts, expected.split(' ')) && posts.every((e, j) => e.n === j + 1 && e.recipient === target.hwnd)
      ok &&= equal(call.notices, want.length ? notice : [])
      ok &&= equal(posts.filter(e => e.posted).map(e => e.recipient), received.map(e => e.hwnd))
    }
    if (!early && op === 'keyMid') ok &&= received.every(e => e.f9 === 0)
    if (!early && expected.startsWith('!') && op !== 'moveFirst') ok &&= ack.message?.includes('No window messages were queued.') === true
    if (action === drag) {
      const { x, y, width, height } = p.window.bounds
      let index = 0
      for (const e of received) {
        if (e.value === 'move' && e.mask === 1) index++
        ok &&= Math.abs(e.x - (x + width * (160 + 22 * index) / 1000)) <= 2 && Math.abs(e.y - (y + height * 0.52)) <= 2
        if (e.value === 'move') last = e
        else ok &&= !!last && e.x === last.x && e.y === last.y
      }
    } else if (op.startsWith('lastPosition')) ok &&= received.every(e => last && e.x === last.x && e.y === last.y)
    else ok &&= received.filter(e => e.via === 'Mouse').every(e => e.x === target.x + 80 && e.y === target.y + 46)
    results[op] = ok && reported(ack, call, expected, op)
  }
  if (probe) assert.equal(cursor, p.trace.length)
  results.noHolds = !p.initial.includes('still held') && !p.final.includes('still held')
  return results
}
