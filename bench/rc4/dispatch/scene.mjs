import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { selectWindow } from '../../harness/programs.mjs'

export const imageNames = ['before', 'after', 'watch']
const plan = ['f9:down', 'f8:down', 'f8:up']
export const samples = [false, false, false, false, false, true, true, true, ...plan.map(() => true), true, false, false, false, false]
const first = text => JSON.parse(text.split('\n')[0])

export async function run({ cua, fixture, recheck, withPeer, p, app, receipt }) {
  const { pid, events, title } = fixture
  const trace = join(dirname(receipt.provider.server.path), 'dispatch.jsonl')
  await withPeer(pid, async peer => {
    await recheck(pid)
    p.peer = first((await peer.run(selectWindow({ app, title }), 'Select same pads independently')).text)
    assert.equal(p.peer.windowId, p.window.windowId)
    await recheck(pid)
    const shot = await peer.run('inspect(fx.app.appHandle); inspect(await fx.win.getScreenshot())', 'Observe before refused input')
    p.observer = shot.text
    const images = shot.content.filter(c => c.type === 'image')
    assert.equal(images.length, 1)
    receipt.images.watch = images[0].data
    for (const op of plan) {
      await recheck(pid)
      const step = { op, before: events.length }
      p.steps.push(step)
      const [kind, dir] = op.split(':')
      const code = `inspect(JSON.stringify(await fx.win.sendKeyEvent('${kind}', '${dir}')))`
      step.raw = (await cua.run(code, 'Dispatch: ' + op)).text
      assert.notEqual(first(step.raw).foregroundChanged, true)
    }
  })
  p.trace = readFileSync(trace, 'utf8').trim().split('\n').map(line => JSON.parse(line))
}

export function evaluate(p) {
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
  assert.deepEqual(messages.slice(0, 2).map(e => e.value), ['f8:down', 'f8:up'])
  return { dispatched: first(p.steps[0].raw).dispatched === false && denied.result.dispatched === false,
    holds: !p.steps[0].raw.includes('still held'), quiet: denied.notices.length === 0,
    trigger: accepted.notices.length === 1 && accepted.notices[0].source === 'agent' }
}
