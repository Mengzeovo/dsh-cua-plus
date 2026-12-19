import assert from 'node:assert/strict'
import { nativeSource, revisions } from '../abba/plan.mjs'

// Shared, closed mapping: no script names, command lines or external Git refs as input.
export function scenario(feature) {
  if (feature === 'builtin-native') return { partition: '02', keyboard: false, plus: false, backendRevision: null }
  if (feature === 'plus-keyboard') return { partition: '03', keyboard: true, plus: true, backendRevision: revisions.B }
  const candidate = { partition: '04', keyboard: true, plus: true, backendRevision: 'clean-head' }
  if (feature === 'candidate-keyboard') return candidate
  if (feature === 'candidate-recipient') return { ...candidate, recipient: true }
  const { plus, backendRevision } = nativeSource(feature)
  return { partition: '11', keyboard: false, plus, backendRevision }
}

// New tasks must explicitly register their own branch and evidence partition after review.
export function requireKeyboardCandidate(branch, changed) {
  assert.equal(branch, 'rc4/t04')
  for (const path of changed) {
    assert.ok(new RegExp('^bench/rc4/(keyboard|host)/[a-zA-Z0-9_.-]+$').test(path) ||
      new RegExp('^upstream/computer-use/cua-windows/native/(entry|tests)/[a-zA-Z0-9_.-]+[.]cs$').test(path),
    `unexpected candidate change: ${path}`)
  }
}
