import { nativeSource, revisions } from '../abba/plan.mjs'

// Shared, closed mapping: no script names, command lines or external Git refs as input.
export function scenario(feature) {
  if (feature === 'builtin-native') return { partition: '02', keyboard: false, plus: false, backendRevision: null }
  if (feature === 'plus-keyboard') return { partition: '03', keyboard: true, plus: true, backendRevision: revisions.B }
  const { plus, backendRevision } = nativeSource(feature)
  return { partition: '11', keyboard: false, plus, backendRevision }
}
