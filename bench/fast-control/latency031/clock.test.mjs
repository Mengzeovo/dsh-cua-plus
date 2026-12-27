import assert from 'node:assert/strict'
import test from 'node:test'
import { trials } from '../accept031/receipt.mjs'
import { windowFixture } from '../forms-host/window.mjs'

test('punctuated-label adds only a static caption to each three-field observation', () => {
  const { args } = trials('caption')[0].request
  for (const extraFields of [undefined, args.extraFields]) {
    const entry = { args: { ...args, extraFields } }
    const normal = windowFixture(entry)
    const caption = windowFixture({ ...entry, scenario: 'punctuated-label' })
    for (let i = 0; i < 2; i++) {
      const observe = { method: 'getState', params: args }
      const tree = normal.receive(observe).tree
      const changed = caption.receive(observe).tree
      assert.equal(changed, extraFields ? tree.replace('  - [42/30]', '  - [42/40] Text "标题："\n  - [42/30]') : tree)
    }
  }
})

import { runHost, skipHost } from '../forms-host/fixture.mjs'

for (const mode of ['dedicated', 'ptc']) {
  test(`${mode}: registered task records final receiver return, cleanup and result before outer exit`, { skip: skipHost }, () => {
    const [{ request }] = trials('clock')
    const [sample] = runHost(mode, [request], { diagnostic: true, deliveryTiming: true })
    assert.equal(sample.result.outcome, 'verified')
    assert.ok(sample.clock, 'missing return clock after final getState delivery')
    const { marks } = sample.clock
    assert.deepEqual(marks[0], { kind: 'outer.start', at: 0 })
    assert.deepEqual(marks.at(-1), { kind: 'outer.end', at: sample.wallMs })
    assert.deepEqual(marks.filter(m => m.kind === 'receiver.start').map(m => m.at), sample.deliveryOffsetsMs)
    assert.equal(marks.filter(m => m.kind === 'receiver.end').length, 10)
    const stages = ['form.start', 'receiver.end', 'cleanup.start', 'cleanup.end', 'result.ready', 'form.result']
    if (mode === 'ptc') stages.push('program.finish', 'terminate.start', 'terminate.wait', 'terminate.end', 'program.result')
    else assert.ok(!marks.some(m => m.kind.startsWith('terminate.')))
    assert.deepEqual(marks.filter((m, i) => stages.includes(m.kind) && !marks.slice(i + 1).some(n => n.kind === m.kind)).map(m => m.kind), stages)
    assert.ok(marks.every((m, i) => Number.isFinite(m.at) && (!i || m.at >= marks[i - 1].at)))
  })
}

test('PTC controls issue no actions and retained execution accounts for release separately', { skip: skipHost }, () => {
  const [empty, small] = runHost('ptc', ['empty', 'small'].map(control => ({ control })),
    { diagnostic: true, retained: true })
  for (const row of [empty, small]) {
    assert.equal(row.outerCalls, 1)
    assert.equal(row.isError, false)
    assert.deepEqual(row.calls, [])
    assert.ok(!row.clock.marks.some(m => m.kind === 'form.start' || m.kind === 'terminate.start'))
  }
  assert.ok(empty.clock.marks.some(m => m.kind === 'program.spawn'))
  assert.ok(!small.clock.marks.some(m => m.kind === 'program.spawn'))
  assert.equal(empty.release, undefined)
  assert.ok(small.release.wallMs >= 0)
  assert.ok(small.release.marks.some(m => m.kind === 'terminate.wait'))
})
