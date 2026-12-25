// A single public setValue, then (only after independent receipt and read-back) one invoke.
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { runMonitoredPair } from './pair-scene.mjs'
import { checkButtonTiming, checkFocusPrefix, checkFocusState, focusValue } from './focus-verdict.mjs'

export function runFocus(args) {
  return runMonitoredPair(args, { kind: 'focus', checkPrefix: checkFocusPrefix, expected: focusValue, perform })
}

async function perform({ id, row, request, check, observe, run, guard, recheck, mode }) {
  const { B } = request.windows
  const actions = row.actions = []
  const value = focusValue(id)
  const targets = checkFocusState(row.before, row, '', mode.shellWitness)
  for (const [i, method] of ['setValue', 'invoke'].entries()) {
    if (i) {
      await observe(row.middle = {}, 1)
      assert.deepEqual(checkFocusState(row.middle, row, value, mode.shellWitness), targets)
    }
    const state = (i ? row.middle : row.before).B
    // Read and resolve separately: if observation changes the foreground, stop before acting.
    const binding = [guard('B'),
      `if (APP.appHandle !== ${JSON.stringify(state.appHandle)} || !ws[0].isOnScreen) throw new Error('fixture changed');`,
    ].join('\n')
    const want = i ? { role: 'Button', automationId: 'submitB' } : { role: 'Edit', automationId: 'textB' }
    await recheck(B.pid)
    check(i)
    const elementId = await run([binding,
      'const fresh = await W.getAccessibilityTree();',
      `if (fresh !== ${JSON.stringify(state.tree)}) throw new Error('B snapshot changed');`,
      `inspect(JSON.stringify(globalThis.lab05B.findControl(fresh, ${JSON.stringify(want)})));`,
    ].join('\n'), 'Resolve B ' + method)
    assert.equal(elementId, targets[i])
    const code = [binding,
      `const el = ${JSON.stringify(elementId)};`,
      i ? 'const res = await W.invoke(el);' : `const res = await W.setValue(el, ${JSON.stringify(value)});`,
      'inspect(JSON.stringify(res));',
    ].join('\n')
    await recheck(B.pid)
    check(i)
    const act = { method, elementId, windowId: B.windowId, intentAt: Date.now(), dispatchAt: null,
      prefix: { A: row.streams.A.length, B: row.streams.B.length } }
    actions.push(act)
    act.result = await run(code, 'Focus B ' + method)
    act.replyAt = Date.now()
    assert.ok(act.result.dispatched === true && act.result.foregroundChanged === false, method + ' incomplete or foreground unknown/changed')
    // Only wait for independent observability. Never send the action again.
    const message = i === 1 && mode.buttonMessage
    await delay(message ? 1800 : 300)
    const { received } = check(i + 1)
    if (message) checkButtonTiming(received[i], act, row.streams)
    assert.ok(received[i].wall >= act.intentAt, 'receipt predates intent')
    const since = Math.max(act.replyAt, received[i].wall)
    for (const role of ['A', 'B']) {
      assert.ok(row.streams[role].some(e => e.via === 'Sample' && e.wall > since), 'missing post-action observation')
    }
  }
}
