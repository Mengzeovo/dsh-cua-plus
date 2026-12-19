// K2 runs on the original K1 fixture immediately after its first program-error cleanup.
import assert from 'node:assert/strict'
import { isDeepStrictEqual as equal } from 'node:util'
import { held, evaluate } from './guard.mjs'

const normal = 'enter', pad = 'kp_enter', shift = 'shift'
const nDown = '13:down:0', pDown = '13:down:1', nUp = '13:up:0', pUp = '13:up:1'
const step = (op, keys, held, error) => ({ op, keys, held, error, enter: held.includes(normal) || held.includes(pad), shift: held.includes(shift) })
const n = step('enter down', [nDown], [normal])
const p = step('kp_enter down', [pDown], [pad])
const np = [n, step('kp_enter down', [pDown], [normal, pad])]
const pn = [p, step('return down', [nDown], [pad, normal])]
const releaseN = step('return up', [nUp], [pad])
const releaseP = step('kp_enter up', [pUp], [normal])
const lastN = step('enter up', [nUp], [])
const lastP = step('kp_enter up', [pUp], [])
const clean = (...keys) => step('fail', keys, [])
const busy = (op, held) => step(op, [], held, 'INPUT_BUSY')

// Literal expected messages after each call, including every intentionally induced failure.
const probes = {
  ordinaryFirst: [...np, releaseN, lastP, clean()],
  keypadFirst: [...pn, releaseP, lastN, clean()],
  normalLifo: [...np, releaseP, lastN, clean()],
  keypadLifo: [...pn, releaseN, lastP, clean()],
  missingNormal: [...np, releaseP, clean(nUp), clean()],
  missingPad: [...pn, step('enter up', [nUp], [pad]), clean(pUp), clean()],
  reverse: [...pn, clean(nUp, pUp), clean()],
  shortcuts: [n, busy('return press', [normal]), step('kp_enter press', [pDown, pUp], [normal]),
    busy('enter press', [normal]), step('return up', [nUp], []),
    p, busy('kp_enter press', [pad]), step('return press', [nDown, nUp], [pad]),
    busy('kp_enter press', [pad]), lastP, clean()],
  modifier: [step('shift down', ['16:down:0'], [shift]), step('enter down', [nDown], [shift, normal]),
    step('kp_enter down', [pDown], [shift, normal, pad]), step('return up', [nUp], [shift, pad]),
    busy('kp_enter press', [shift, pad]), step('kp_enter up', [pUp], [shift]),
    busy('f7 shifted', [shift]), step('shift up', ['16:up:0'], []), clean()],
}
export const pairImages = Object.keys(probes)
export const pairSamples = 1 + Object.values(probes).flat().length * 2 // app handle + each action and observation

export function scorePair(actual, expected) {
  const result = expected.error ? equal(actual.result, { error: expected.error })
    : actual.result.dispatched === true && !actual.result.error && actual.result.foregroundChanged !== true
  return result && equal(actual.messages, expected.keys) && equal(actual.held, expected.held) &&
    equal(actual.state, expected.keys.map(() => [Number(expected.enter), Number(!!expected.shift)]))
}

export function evaluatePairs(record) {
  const { events, baseEnd, app, window: { windowId } } = record
  const verdict = evaluate({ ...record, events: events.slice(0, baseEnd) })
  const receiver = events.slice(0, baseEnd).find(e => e.via === 'Control' && e.field === 'text2').hwnd
  assert.ok(app && Number.isInteger(baseEnd) && baseEnd >= record.actions.at(-1).end)
  assert.deepEqual(record.pairs.map(c => c.name), pairImages)
  function reminders(text) {
    const names = held(text, windowId)
    assert.deepEqual([...text.matchAll(/^- Key .+, appHandle ("[^"]+"),/gm)].map(m => JSON.parse(m[1])), Array(names.length).fill(app))
    return names
  }
  reminders(record.actions.at(-1).raw)
  let cursor = baseEnd
  for (const { name, actions } of record.pairs) {
    const want = probes[name]
    assert.deepEqual(actions.map(a => a.op), want.map(s => s.op))
    // Both reverse orders must pass: never overwrite a failed F9 + Enter + keypad baseline.
    verdict[name] ??= true
    for (const [i, a] of actions.entries()) {
      assert.equal(a.before, cursor)
      assert.ok(Number.isInteger(a.end) && a.end >= cursor && a.end <= events.length)
      const batch = events.slice(cursor, a.end)
      for (const e of batch) {
        assert.equal(e.seq, ++cursor)
        assert.deepEqual([e.via, e.window, e.hwnd, e.focus], ['WindowMessage', windowId, receiver, 'text2'])
        assert.ok(e.value.startsWith('text2:'))
      }
      const messages = batch.map(e => e.value.slice(6))
      const state = batch.map(e => [e.enter, e.shift])
      const held = reminders(a.observation)
      if (a.op === 'fail') {
        assert.match(a.raw, /Error: rc4_pair_cleanup_probe\b/)
        const expectedState = want[i].keys.map((_, j, keys) => [Number(j + 1 < keys.length), 0])
        if (!equal(messages, want[i].keys) || held.length || !equal(state, expectedState)) verdict[name] = false
      } else {
        const result = JSON.parse(a.raw.split('\n')[0])
        if (!equal(held, reminders(a.raw)) || !scorePair({ result, messages, state, held }, want[i])) verdict[name] = false
      }
    }
  }
  assert.equal(cursor, events.length, 'unattributed late messages')
  return verdict
}

export async function runPairs(record, call, observe) {
  record.baseEnd = record.events.length
  const handle = await call('inspect(JSON.stringify(fx.app.appHandle))', 'Check keyboard app identity')
  record.app = JSON.parse(handle.text.split('\n')[0])
  record.pairs = []
  for (const [name, steps] of Object.entries(probes)) {
    const actions = []
    record.pairs.push({ name, actions })
    for (const { op } of steps) {
      const a = { op, before: record.events.length }
      actions.push(a)
      if (op === 'fail') {
        try { await call(`throw new Error('rc4_pair_cleanup_probe')`, `Check ${name} program-error cleanup`) }
        catch (error) { a.raw = error.message }
        assert.match(a.raw, /Error: rc4_pair_cleanup_probe\b/)
      } else {
        const [key, action] = op.split(' ')
        const expression = action === 'shifted' ? `pressKey('f7', ['shift'])` : action === 'press'
          ? `pressKey('${key}')` : `sendKeyEvent('${key}', '${action}')`
        const result = await call([
          `try { inspect(JSON.stringify(await fx.win.${expression})) }`,
          `catch (e) {`,
          `  const error = e.code ?? /(?:INPUT_BUSY|INPUT_NOT_HELD)/.exec(e.message)?.[0]`,
          `  if (!['INPUT_BUSY', 'INPUT_NOT_HELD'].includes(error)) throw e`,
          `  inspect(JSON.stringify({ error }))`,
          `}`,
        ].join('\n'), `Enter ${name}: ${op}`)
        a.raw = result.text
        const ack = JSON.parse(a.raw.split('\n')[0])
        assert.notEqual(ack.foregroundChanged, true)
        if (action === 'down') assert.equal(ack.dispatched, true)
      }
      a.observation = await observe('text2', actions.length === steps.length ? name : undefined)
      a.end = record.events.length
      if (op === 'fail') assert.deepEqual(held(a.observation, record.window.windowId), [])
    }
  }
}
