import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual as equal } from 'node:util'
import { selectWindow } from '../../harness/programs.mjs'

export const imageNames = ['before', 'after', 'watch']
export const framesFor = () => imageNames
export const samplesFor = () => [false, false, false, false, false, true, true, true, true, true, false, false, false, false]
const first = raw => JSON.parse(raw.split('\n')[0])

export async function run({ cua, fixture, recheck, withPeer, p, app, receipt }) {
  const { pid, events, title } = fixture
  const trace = join(dirname(receipt.provider.server.path), 'dispatch.jsonl')
  await withPeer(pid, async peer => {
    await recheck(pid)
    p.peer = first((await peer.run(selectWindow({ app, title }), 'Observe the same test pads')).text)
    assert.deepEqual(p.peer, p.window)
    await recheck(pid)
    const shot = await peer.run('inspect(fx.app.appHandle); inspect(await fx.win.getScreenshot())', 'Observe before incomplete chord')
    p.observer = shot.text.split('\n')[0]
    const images = shot.content.filter(c => c.type === 'image')
    assert.equal(images.length, 1)
    receipt.images.watch = images[0].data
    await recheck(pid)
    const s = { op: 'chord', before: events.length }
    p.steps.push(s)
    s.raw = (await cua.run([
      `try { inspect(JSON.stringify(await fx.win.pressKey('f9', ['shift']))) }`,
      `catch (e) { inspect(JSON.stringify({ error: e.code, message: e.message })) }`,
    ].join('\n'), 'Press Shift+F9 once')).text
    assert.notEqual(first(s.raw).foregroundChanged, true)
  })
  p.trace = readFileSync(trace, 'utf8').trim().split('\n').map(line => JSON.parse(line))
}

export function evaluate(p, feature, build) {
  assert.deepEqual(p.peer, p.window)
  assert.match(p.title, /^dsh-cua dispatch [a-f0-9]{6}$/)
  assert.equal(p.window.title, p.title)
  const id = p.window.windowId
  const [a, b, shown, ...received] = p.events
  assert.deepEqual([a.field, b.field, shown.hwnd], ['origin', 'outside', id])
  assert.ok(p.tree.includes(p.title) && p.tree.includes('Submitted 0'))
  assert.ok(p.events.every((e, i) => e.window === id && e.pointer === a.pointer && e.seq === i + 1))
  const [actor, watch, ...posts] = p.trace
  const call = posts.pop()
  assert.equal(actor.method, 'screenshot')
  assert.equal(watch.method, 'screenshot')
  assert.notEqual(actor.observer, watch.observer)
  assert.deepEqual([call.actor, call.observer, call.method], [actor.observer, watch.observer, 'pressKey'])
  assert.ok(posts.every(e => e.valid && e.entered && e.recipient === a.hwnd && e.refused === !e.posted))
  const attempts = posts.map(e => [e.message, e.flags, e.posted])
  assert.deepEqual(attempts.slice(0, 2), [[256, 16, true], [256, 120, false]])
  assert.equal(p.steps.length, 1)
  assert.equal(p.steps[0].before, 3)
  const action = first(p.steps[0].raw)
  return {
    ...(['1f147e7ef1f4439c9dbbded6e18473d3354f9270', '0cbc21b67ce86b025ce3714b1705fd5fd9b4c96c'].includes(build?.driverRevision)
      ? {} : { keyState: received.every(e => e.f9 === 0) }),
    partial: !!call.error && call.result === null && /partial/i.test(action.message) && action.dispatched === undefined,
    cleanup: equal(attempts.slice(2), [[257, 16, true]]),
    messages: equal(received.map(e => [e.hwnd, e.value]), [[a.hwnd, 'shift:down'], [a.hwnd, 'shift:up']]),
    holds: [p.initial, p.steps[0].raw, p.final].every(s => !s.includes('still held')),
    activity: equal(call.notices, [{ appHandle: p.observer, windowId: id, source: 'agent' }]),
  }
}
