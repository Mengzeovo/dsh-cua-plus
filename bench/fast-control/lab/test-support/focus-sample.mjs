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
