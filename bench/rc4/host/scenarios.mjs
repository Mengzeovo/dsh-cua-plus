import assert from 'node:assert/strict'
import { nativeSource, revisions } from '../abba/plan.mjs'

export const previousDispatch = '1aba533faebd3dddbfcf394755cdbef2881f0cc1'

// Shared, closed mapping: no script names, command lines or external Git refs as input.
export function scenario(feature) {
  if (feature === 'builtin-native') return { partition: '02', keyboard: false, plus: false, backendRevision: null }
  if (feature === 'plus-keyboard') return { partition: '03', keyboard: true, plus: true, backendRevision: revisions.B }
  if (feature === 'plus-dpi') return { partition: '10', keyboard: false, plus: true, backendRevision: revisions.B }
  const candidate = { partition: '04', keyboard: true, plus: true, backendRevision: 'clean-head' }
  if (feature === 'candidate-keyboard') return candidate
  if (feature === 'candidate-recipient') return { ...candidate, recipient: true }
  if (feature === 'enter-keyboard') return { ...candidate, partition: '05' }
  if (feature === 'enter-pairs') return { ...candidate, partition: '05', pairs: true }
  if (feature === 'enter-recipient') return { ...candidate, partition: '05', recipient: true }
  const mouse = { ...candidate, partition: '06' }
  if (feature === 'mouse-capture') return { ...mouse, mouse: true }
  if (feature === 'mouse-buttons') return { ...mouse, mouse: true, buttons: true }
  if (feature === 'mouse-mixed') return { ...mouse, mouse: true, mixed: true }
  if (feature === 'mouse-keyboard') return mouse
  if (feature === 'mouse-pairs') return { ...mouse, pairs: true }
  if (feature === 'mouse-recipient') return { ...mouse, recipient: true }
  const paired = { ...candidate, partition: '07' }
  if (feature === 'dispatch-buttons') return { ...paired, mouse: true, buttons: true }
  if (feature === 'dispatch-mixed') return { ...paired, mouse: true, mixed: true }
  if (feature === 'dispatch-pairs') return { ...paired, pairs: true }
  if (feature === 'dispatch-recipient') return { ...paired, recipient: true }
  if (feature === 'dispatch-business') return { ...paired, mouse: true, business: true }
  const dispatch = { ...candidate, partition: '07', mouse: true, probe: true }
  if (feature === 'dispatch-fixed') return { ...dispatch, backendRevision: revisions.B }
  if (feature === 'dispatch-candidate') return dispatch
  const partial = { ...candidate, partition: '08', mouse: true, partial: true, probe: true }
  if (feature === 'partial-key') return partial
  if (feature === 'partial-fixed') return { ...partial, matrix: true, backendRevision: previousDispatch }
  if (feature === 'partial-candidate') return { ...partial, matrix: true }
  if (feature === 'partial-normal') return { ...candidate, partition: '08', mouse: true, matrix: true }
  if (feature === 'partial-single') return { ...dispatch, partition: '08' }
  if (feature === 'partial-buttons') return { ...mouse, partition: '08', mouse: true, buttons: true }
  if (feature === 'partial-mixed') return { ...mouse, partition: '08', mouse: true, mixed: true }
  if (feature === 'partial-pairs') return { ...mouse, partition: '08', pairs: true }
  if (feature === 'partial-recipient') return { ...mouse, partition: '08', recipient: true }
  const v022 = { partition: '13', keyboard: true, plus: true, v022: true, backendRevision: 'clean-head' }
  if (feature === 'plus-uwp') return { partition: '09', keyboard: false, plus: true, uwp: true, v022: true, backendRevision: 'clean-head' }
  if (feature === 'v022-dpi') return { partition: '10', keyboard: false, plus: true, dpi: true, v022: true, backendRevision: 'clean-head' }
  if (feature === 'v022-native') return { partition: '12', keyboard: false, plus: true, v022: true, backendRevision: 'clean-head' }
  if (feature === 'v022-normal') return { ...v022, mouse: true, matrix: true }
  if (feature === 'v022-dispatch-probe') return { ...v022, mouse: true, partial: true, probe: true, matrix: true }
  if (feature === 'v022-buttons') return { ...v022, mouse: true, buttons: true }
  if (feature === 'v022-mixed') return { ...v022, mouse: true, mixed: true }
  if (feature === 'v022-pairs') return { ...v022, pairs: true }
  if (feature === 'v022-recipient') return { ...v022, recipient: true }
  const { plus, backendRevision } = nativeSource(feature)
  return { partition: '11', keyboard: false, plus, backendRevision }
}

export function requireV022Candidate(branch) {
  assert.equal(branch, 'fix/v022-rc4-com')
}

// New tasks must explicitly register their own branch and evidence partition after review.
export function requireKeyboardCandidate(branch, changed, partition = '04') {
  assert.ok(['04', '05', '06', '07', '08'].includes(partition))
  assert.equal(branch, 'rc4/t' + partition)
  for (const path of changed) {
    if (['07', '08'].includes(partition) && (['bench/rc4/mouse/scenario.mjs', 'bench/rc4/mouse/Fixture.cs', 'bench/rc4/mouse/guard.mjs'].includes(path) || /^bench\/rc4\/dispatch\/[a-zA-Z0-9_.-]+$/.test(path))) continue
    if (partition === '06' && (path === 'bench/harness/dsh-mcp.mjs' || /^bench\/rc4\/mouse\/[a-zA-Z0-9_.-]+$/.test(path))) continue
    assert.ok(new RegExp('^bench/rc4/(keyboard|host)/[a-zA-Z0-9_.-]+$').test(path) ||
      new RegExp('^upstream/computer-use/cua-windows/native/(entry|tests)/[a-zA-Z0-9_.-]+[.]cs$').test(path),
    `unexpected candidate change: ${path}`)
  }
}
