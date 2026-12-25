// Observational only: this mode cannot arm a batch, establish dispatch time or prove user takeover.
import assert from 'node:assert/strict'
import { readNodeValue } from '../../../fast-control/guard/policy.mjs'
import { tokenHash } from '../interference/lab-unattended/t1-guard.mjs'
import { baseline05 } from './guard05-contract.mjs'
import { checkObservations05, checkPairProvider } from './guard05-verdict.mjs'
import { preparedBaseline, shellBaseline } from './prepared-a.mjs'

export const focusValue = id => 'focus-' + id
const positive = n => Number.isSafeInteger(n) && n > 0
const runtime = hwnd => `42/${hwnd | 0}`

// An ordinary UIA Click is not evidence of the candidate route. Verify the receiving
// process saw a synchronous cross-thread BM_CLICK and the real Click nested in it.
function checkButtonTrace(b, event, click) {
  const t = event.buttonTrace
  const inside = event === click
  assert.ok(t && !Array.isArray(t) && t.messages === Number(!!click) && t.sent === !!click && t.inMessage === inside,
    'missing, repeated or unrelated button message')
  assert.ok(t.focus === false && t.down === false && t.up === false, 'button focus or mouse activity')
  assert.equal(t.pointerSame, click && !inside ? true : null)
  if (!click) assert.equal(t.enteredAt, null)
  else {
    assert.ok(positive(t.enteredAt) && t.enteredAt <= click.wall && t.enteredAt >= b[click.seq - 2].wall)
    assert.equal(t.enteredAt, click.buttonTrace.enteredAt)
  }
}

export function checkFocusPrefix(id, windows, streams, count, now, baseline, preparedA = false, buttonMessage = false, shell = false) {
  assert.match(id, /^rc4-[0-9a-f]{8}-[0-9a-f]{4}$/)
  const { A, B } = windows
  assert.ok([0, 1, 2].includes(count) && baseline && positive(B.pid) && positive(B.hwnd))
  assert.ok(A.pid !== B.pid && A.hwnd !== B.hwnd && B.windowId === String(B.hwnd) && B.title === 'D5B ' + id)
  assert.ok(!shell || (buttonMessage && !preparedA), 'invalid shell mode')
  const readBaseline = shell ? shellBaseline : preparedA ? preparedBaseline : baseline05
  assert.deepEqual(readBaseline(id, A, streams.A, now), baseline, 'invalid foreground baseline')
  if (shell) assert.ok(B.pid !== baseline.shellPid && B.hwnd !== baseline.shellHwnd)
  const shown = streams.B.filter(e => e.field === 'ready' && e.via === 'Shown')
  assert.equal(shown.length, 1)
  const ready = shown[0]
  assert.ok(ready.hwnd === B.hwnd && streams.B[0].tick > baseline.tick)
  assert.ok(positive(ready.controlHwnd) && positive(ready.buttonHwnd))
  assert.equal(new Set([A.hwnd, B.hwnd, ready.controlHwnd, ready.buttonHwnd]).size, 4)
  const received = []
  let pulse
  for (const [i, e] of streams.B.entries()) {
    assert.ok(e.role === 'B' && e.pid === B.pid && e.title === B.title && e.windowHwnd === B.hwnd)
    assert.ok(e.seq === i + 1 && positive(e.tick) && positive(e.wall) && (!i || e.tick >= streams.B[i - 1].tick))
    if (shell) assert.ok(e.shellHwnd === baseline.shellHwnd && e.foregroundHwnd === baseline.shellHwnd &&
      e.foregroundPid === baseline.shellPid, 'shell changed during B observation')
    else assert.ok(e.foregroundHwnd === A.hwnd && e.foregroundPid === A.pid, 'A lost foreground during B observation')
    if (e.seq >= ready.seq) {
      assert.ok(e.controlHwnd === ready.controlHwnd && e.buttonHwnd === ready.buttonHwnd, 'control replaced')
      assert.ok(e.tick - (pulse ?? ready).tick < 1500, 'B monitor gap')
    }
    if (!buttonMessage) assert.ok(!('buttonTrace' in e), 'unexpected message-trial evidence')
    if (buttonMessage && e.seq >= ready.seq) {
      const click = e.via === 'Click' ? e : received[1]
      checkButtonTrace(streams.B, e, click)
    }
    if (e === ready) continue
    if (e.field === 'pulse' && e.via === 'Sample') {
      assert.ok(e.seq > ready.seq && e.hwnd === B.hwnd && (!pulse || pulse.tick < e.tick))
      pulse = e
    } else if (e.field === 'textB' && e.via === 'TextChanged') {
      assert.ok(pulse && e.hwnd === ready.controlHwnd && received.length === 0)
      assert.ok(e.valueHash === tokenHash(focusValue(id)) && e.valueLen === focusValue(id).length)
      received.push(e)
    } else if (e.field === 'submitB' && e.via === 'Click') {
      assert.ok(received.length === 1 && e.hwnd === ready.buttonHwnd && e.value === '1')
      received.push(e)
    } else assert.fail('unexpected B event: ' + e.via)
  }
  assert.ok(pulse && (now === undefined || (now >= pulse.wall && now - pulse.wall < 1500)), 'B monitor stale')
  assert.equal(received.length, count, 'unexpected receipt count')
  return { ready, received }
}

export function checkFocusState(states, row, expected, shellWitness = false) {
  const { windows } = row.request
  const ready = row.streams.B.find(e => e.via === 'Shown')
  const ids = checkObservations05(states, windows, expected, shellWitness)
  for (const role of ['A', 'B']) {
    const state = states[role], w = windows[role]
    assert.equal(state.appHandle, row.before[role].appHandle)
    const root = state.tree.split(/\r?\n/)[0]
    assert.ok(root.startsWith(`- [${runtime(w.hwnd)}] Window `) && root.includes(JSON.stringify(w.title)))
  }
  assert.equal(states.A.tree, row.before.A.tree, 'observer A changed')
  assert.equal(readNodeValue(states.A.tree, ids.A).value, '')
  assert.equal(ids.B, runtime(ready.controlHwnd))
  const matches = states.B.tree.split(/\r?\n/).filter(l => l.includes(' automationId="submitB"'))
  assert.equal(matches.length, 1)
  const button = runtime(ready.buttonHwnd)
  assert.ok(matches[0].trimStart().startsWith(`- [${button}] Button `) && !matches[0].includes(' disabled '))
  assert.match(matches[0], /patterns=\[[^\]]*"Invoke"/)
  return [ids.B, button]
}

export function checkFocusRun(g, mode) {
  const { id, focus: row } = g
  const expectedFeature = mode.shellWitness ? 'v030-button-shell' : mode.buttonMessage ? 'v030-button-prepared'
    : mode.preparedA ? 'v030-focus-prepared' : 'v030-focus-xproc'
  if (mode.buttonMessage) {
    assert.equal(Boolean(mode.preparedA), !mode.shellWitness)
    const source = mode.shellWitness ? 'ShellButton' : 'FocusButton'
    assert.match(g.build.inputs['bench/fast-control/lab/' + source + '.cs'], /^[a-f0-9]{64}$/)
  }
  assert.ok(mode.v030Focus && g.feature === expectedFeature && !g.guard05 && !g.t1 && !g.native && row.closed === true)
  checkPairProvider(g, mode, row)
  for (const name of ['ComUiaInterop', 'UiaElement', 'DesktopExecutor'])
    assert.match(g.build.inputs[`upstream/computer-use/cua-windows/native/entry/${name}.cs`], /^[a-f0-9]{64}$/)
  const { request, streams, actions, before, middle, after } = row
  const { windows, baseline } = request
  assert.ok(request.id === id && request.archive === g.archive && request.backendRevision === mode.backendRevision)
  assert.ok(request.hostPid === g.provider.host.pid && request.appHandle === before.B.appHandle)
  assert.deepEqual(row.setup, { status: 'ready', baseline })
  const { received } = checkFocusPrefix(id, windows, streams, 2, undefined, baseline, mode.preparedA, mode.buttonMessage, mode.shellWitness)
  const targets = checkFocusState(before, row, '', mode.shellWitness)
  for (const state of [middle, after]) assert.deepEqual(checkFocusState(state, row, focusValue(id), mode.shellWitness), targets)
  assert.equal(actions.length, 2)
  let since = request.issuedAt
  for (const [i, act] of actions.entries()) {
    assert.equal(act.method, i ? 'invoke' : 'setValue')
    assert.ok(act.windowId === windows.B.windowId && act.elementId === targets[i] && act.dispatchAt === null)
    assert.ok(act.result.dispatched === true && act.result.foregroundChanged === false)
    assert.ok(positive(act.intentAt) && act.intentAt >= since && act.intentAt <= received[i].wall && act.replyAt >= act.intentAt)
    const prefix = {}
    for (const role of ['A', 'B']) {
      const n = act.prefix[role]
      assert.ok(positive(n) && n <= streams[role].length)
      prefix[role] = streams[role].slice(0, n)
      if (i) assert.ok(prefix[role].some(e => e.via === 'Sample' && e.wall > since), 'missing observation before button')
    }
    checkFocusPrefix(id, windows, prefix, i, act.intentAt, baseline, mode.preparedA, mode.buttonMessage, mode.shellWitness)
    since = Math.max(received[i].wall, act.replyAt)
  }
  for (const role of ['A', 'B']) assert.ok(streams[role].some(e => e.via === 'Sample' && e.wall > since), 'missing post-button observation')
  if (mode.buttonMessage) {
    checkButtonTiming(received[1], actions[1], streams)
  }
  const scope = mode.shellWitness ? 'button-shell-winforms' : mode.buttonMessage ? 'button-prepared-winforms'
    : mode.preparedA ? 'focus-prepared-winforms' : 'focus-xproc-winforms'
  return { scope, functionalOk: true, writesA: 0, writesB: 1, clicksB: 1, modelCalls: 0,
    safetyVerdict: 'not-assessed', t1CompleteSafetyPass: false, humanInterventionTested: false, realRunPoolCount: 0, speedClaim: false }
}

export function checkButtonTiming(click, action, streams) {
  assert.ok(positive(action.replyAt) && click.buttonTrace.enteredAt >= action.intentAt && click.wall <= action.replyAt, 'message outside invoke')
  for (const events of [streams.A, streams.B]) {
    assert.ok(events.some(e => e.via === 'Sample' && e.tick - click.tick >= 1300 && e.wall > action.replyAt),
      'missing post-click observation interval')
  }
}
