// Synthetic focus-xproc samples for offline tests only, never part of a guest archive.
import { guard05Sample } from './guard05-sample.mjs'
import { tokenHash } from '../../interference/lab-unattended/t1-guard.mjs'

export function focusSample(opts) {
  const { request, streams, setup, exe } = guard05Sample(opts)
  const { windows, appHandle, issuedAt: now } = request
  const value = 'focus-' + request.id
  const states = text => {
    const root = w => `- [42/${w.hwnd}] Window "${w.title}"`
    return {
      A: { ...windows.A, appHandle, tree: root(windows.A) + '\n  - [42/9100] Edit valueWritable=true = "" automationId="textA"' },
      B: { ...windows.B, appHandle, tree: root(windows.B) + `\n  - [42/9101] Edit valueWritable=true = "${text}" automationId="textB"` +
        '\n  - [42/9102] Button "submitB" automationId="submitB" patterns=["Invoke"]' },
    }
  }
  const { A, B } = streams
  Object.assign(B[2], { wall: now + 10, valueHash: tokenHash(value), valueLen: value.length })
  B[3] = { ...B[1], seq: 4, tick: 810, wall: now + 200 }
  B.push({ ...B[1], seq: 5, tick: 925, field: 'submitB', via: 'Click', hwnd: 9102, value: '1', wall: now + 310 },
    { ...B[1], seq: 6, tick: 1010, wall: now + 400 })
  for (const e of B) e.buttonHwnd = 9102
  A.push({ ...A[3], seq: 5, tick: 730, wall: now + 120 }, { ...A[3], seq: 6, tick: 1130, wall: now + 520 })
  const actions = ['setValue', 'invoke'].map((method, i) => ({ method, windowId: windows.B.windowId, elementId: `42/910${1 + i}`,
    intentAt: now + i * 300, replyAt: now + i * 300 + 15, dispatchAt: null, prefix: { A: 4 + i, B: 2 + i * 2 },
    result: { dispatched: true, foregroundChanged: false } }))
  const verdict = { scope: 'focus-xproc-winforms', functionalOk: true, writesA: 0, writesB: 1, clicksB: 1, modelCalls: 0,
    safetyVerdict: 'not-assessed', t1CompleteSafetyPass: false, humanInterventionTested: false, realRunPoolCount: 0, speedClaim: false }
  return { request, streams, setup, exe, before: states(''), middle: states(value), after: states(value), actions, closed: true, verdict }
}

export function preparedSample(opts) {
  const row = focusSample(opts)
  const { A, B } = row.streams
  const now = row.request.issuedAt
  const other = { foregroundHwnd: 8000, foregroundPid: 404 }
  const event = (tick, data = {}) => ({ ...A[1], tick, wall: now - 3500 + tick, prepareHwnd: 9103, ...data })
  const setup = [
    { ...A[0], ...other, prepareHwnd: 9103, wall: now - 3400 }, event(110, other),
    event(200, { field: 'MouseDown', via: 'MouseDown', hwnd: 9103, msg: 0x201 }),
    event(215, { field: 'foreground', via: 'Foreground', fromHwnd: 8000, toHwnd: 9001 }),
    event(225, { field: 'MouseUp', via: 'MouseUp', hwnd: 9103, msg: 0x202 }),
    event(230, { field: 'prepareA', via: 'Click', hwnd: 9103, value: '1' }),
    ...Array.from({ length: 16 }, (_, i) => event(400 + i * 200)),
  ]
  const n = setup.length
  row.streams.A = [...setup, event(3620), event(4020)].map((e, i) => ({ ...e, seq: i + 1 }))
  for (const e of B) e.tick += 2900
  row.setup.baseline = row.request.baseline = { firstSeq: 3, clickSeq: 6, stableSeq: n, tick: 3400 }
  for (const [i, action] of row.actions.entries()) action.prefix.A = n + i
  row.verdict.scope = 'focus-prepared-winforms'
  return row
}

export function buttonSample(opts) {
  return withMessage(preparedSample(opts))
}

function withMessage(row) {
  const { A, B } = row.streams
  const clicked = B[4]
  B.forEach((e, i) => {
    e.buttonTrace = { messages: Number(i >= 4), enteredAt: i >= 4 ? clicked.wall : null,
      sent: i >= 4, inMessage: i === 4, pointerSame: i > 4 ? true : null, focus: false, down: false, up: false }
  })
  for (const stream of [A, B]) {
    const last = stream.at(-1)
    for (let i = 1; i <= 7; i++) stream.push({ ...last, seq: last.seq + i, tick: last.tick + 200 * i, wall: last.wall + 200 * i })
  }
  row.verdict.scope = 'button-prepared-winforms'
  return row
}

export function shellSample(opts) {
  const row = withMessage(focusSample(opts))
  const { A, B } = row.streams
  // Actual multiline A shape from the disposable guest; only its numeric ID is normalized.
  for (const state of [row.before, row.middle, row.after]) {
    state.A.tree = state.A.tree.split('\n')[0] + '\n    - [42/9100] Document valueWritable=unknown selectionWritable=true "用户文本A" = "" automationId="textA" selection=[0,0] patterns=["Scroll", "Text"]'
  }
  const shell = { foregroundHwnd: 8000, foregroundPid: 404, shellHwnd: 8000 }
  for (const e of [...A, ...B]) Object.assign(e, shell)
  A[0].startup = { beforeCreateHwnd: 8000, beforeCreatePid: 404, shellDesktop: true,
    showWithoutActivation: true, visibleStyle: true, minimized: false }
  row.setup.baseline = row.request.baseline = { stableSeq: 4, tick: 530, shellHwnd: 8000, shellPid: 404 }
  row.verdict.scope = 'button-shell-winforms'
  return row
}
