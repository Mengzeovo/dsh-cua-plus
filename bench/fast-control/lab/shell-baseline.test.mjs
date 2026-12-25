import test from 'node:test'
import assert from 'node:assert/strict'
import { shellSample } from './test-support/focus-sample.mjs'
import { checkFocusPrefix } from './focus-verdict.mjs'
import { checkObservations05 } from './guard05-verdict.mjs'

test('passive shell witness is distinct from prepared A and cannot accept a normal window or a handoff', () => {
  const id = 'rc4-12345678-9000'
  const { request, streams } = shellSample({ id })
  const check = (s, passive) => checkFocusPrefix(id, request.windows, s, 2, undefined, request.baseline, false, true, passive)
  assert.throws(() => check(streams, false))
  assert.equal(check(streams, true).received.length, 2)
  for (const damage of [
    s => delete s.A[0].startup, s => s.A[0].startup.beforeCreatePid++, s => s.A[0].startup.shellDesktop = false,
    s => s.A[0].startup.showWithoutActivation = false, s => s.A[2].foregroundPid++, s => s.A[2].shellHwnd++,
    s => s.A[3].via = 'Activated', s => s.A.at(-1).foregroundHwnd++, s => s.B[4].shellHwnd++,
    s => s.A[2].via = 'MouseDown', s => s.B[2].foregroundPid++, s => s.B[1].foregroundHwnd++,
    s => s.B.at(-1).buttonTrace.pointerSame = false, s => s.B[4].buttonTrace.inMessage = false,
  ]) {
    const copy = structuredClone(streams)
    damage(copy)
    assert.throws(() => check(copy, true), String(damage))
  }
})

test('rc4-2db3a507-ea37: the passive multiline witness is a Document, but B must remain a writable Edit', () => {
  const row = shellSample({ id: 'rc4-12345678-9000' })
  const { windows } = row.request
  const inspect = states => checkObservations05(states, windows, '', true)
  assert.throws(() => checkObservations05(row.before, windows, ''))
  assert.deepEqual(inspect(row.before), { A: '42/9100', B: '42/9101' })
  for (const mutate of [
    a => a.A.tree += '\n' + a.A.tree.split('\n')[1],
    a => a.A.tree = a.A.tree.replace(' = ""', ' = "changed"'),
    a => a.A.tree = a.A.tree.replace('Document ', 'Document focused '),
    a => a.A.tree = a.A.tree.replace('Document ', 'Pane '),
    a => a.A.tree = a.A.tree.replace('valueWritable=unknown', 'valueWritable=true'),
    a => a.B.tree = a.B.tree.replace('] Edit ', '] Document '),
    a => a.B.tree = a.B.tree.replace('valueWritable=true', 'valueWritable=unknown'),
  ]) {
    const states = structuredClone(row.before)
    mutate(states)
    assert.throws(() => inspect(states), String(mutate))
  }
})
