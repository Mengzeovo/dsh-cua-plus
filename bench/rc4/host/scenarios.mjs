import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import { nativeSource, revisions } from '../abba/plan.mjs'

export const previousDispatch = '1aba533faebd3dddbfcf394755cdbef2881f0cc1'

// Shared, closed mapping: no script names, command lines or external Git refs as input.
// v0.3.0 model-free functional lab: fixed full Plus commits, never a branch name or clean-head.
export const v030Backends = Object.freeze({
  v022: 'e417c971cffff76ce776121b6bb4977cb0375591',
  integration: '7cfea443047494e2ab0e01fdce6f4de2e0fa2782',
  guard05: '44ae0f37272e8a7587dbdfec33dfa276b3945d38',
  focus: '814fd364e6ff3e836811869f30b893627b7c9563',
  button: 'c4a35f397908ea658d0f5eda5b5244ba0990135e',
  shell: '7b1bc388d09c3ef3b51382785be861d60acdf8cf',
})

export function requireV030Branch(branch) {
  assert.equal(typeof branch, 'string', 'v030 branch must be a string')
  assert.ok(branch === 'integration/v030-fast-control' || /^v030\/[a-z0-9][a-z0-9-]*$/.test(branch), 'branch is not a v030 review or integration branch')
}

export function v030EvidenceDir(main, mode, id) {
  assert.ok(mode?.v030 === true, 'v030 evidence directory only for v030 modes')
  assert.match(id, /^rc4-[0-9a-f]{8}-[0-9a-f]{4}$/, 'run id format')
  const base = resolve(main, '.scratch/v0.3.0-fast-control/evidence/lab')
  const dir = resolve(join(base, id))
  assert.equal(resolve(dir, '..'), base)
  return dir
}

export function checkV030GitFacts({ branch, revision, integrationHead, isAncestor, clean }) {
  requireV030Branch(branch)
  assert.match(revision, /^[0-9a-f]{40}$/, 'revision must be a full commit id')
  assert.match(integrationHead, /^[0-9a-f]{40}$/, 'integration head must be a full commit id')
  assert.equal(isAncestor, true, 'v030 integration branch must be an ancestor of HEAD')
  assert.equal(clean, true, 'v030 run requires a clean worktree')
}

// rc.4 sends the Windows display name, not a file path. Bind the exact form to the
// two independently re-sampled fixture processes. Never match other prompt fields.
export function t1SessionMatcher(exe, tracked, liveFixtures) {
  const question = 'Allow computer use to launch if needed, read, capture, and control dsh-cua-fixture03?'
  const messages = [
    question + '\n\nOnce allowed, the agent can view and operate this app for this session.',
    question + '\n\nOnce allowed, the agent can view and operate this app. You can manage app permissions anytime in plugin settings.',
  ]
  let used = false
  return { test(text) {
    if (used) return false
    used = true
    try {
      const { mode, message, requestedSchema } = JSON.parse(text)
      if (mode !== 'form' || !messages.includes(message)) return false
      const { properties, required } = requestedSchema
      assert.deepEqual(Object.keys(properties), ['decision'])
      assert.deepEqual(required, ['decision'])
      const labels = properties.decision.enum
      if (properties.decision.type !== 'string' || !Array.isArray(labels)) return false
      const expected = ['Allow for this session', 'Deny']
      if (labels.length === 4) expected.push('Always allow', 'Always deny')
      assert.deepEqual(labels, expected)
      const pids = new Set(tracked.map(f => f.ProcessId))
      if (tracked.length !== 2 || pids.size !== 2 || tracked.some(f => f.ExecutablePath !== exe || !Number.isSafeInteger(f.ProcessId) || f.ProcessId <= 0)) return false
      const live = liveFixtures()
      return live.length === 2 && live.every(f => f.ExecutablePath === exe && pids.delete(f.ProcessId))
    } catch { return false }
  } }
}

export function launchAllowed(mode, nativeFixtureExe, t1FixtureExe) {
  return mode?.v030T1 || mode?.v030Guard05 || mode?.v030Focus ? [t1FixtureExe] : [nativeFixtureExe]
}

export function v030ExtraSources(mode) {
  assert.equal(mode?.v030, true, 'v030ExtraSources only for v030 modes')
  if (mode.labKind === 'form') return []
  const fixture03 = [
    'bench/fast-control/interference/Fixture03.cs',
    'bench/fast-control/interference/lab-unattended/t1-guard.mjs',
    'bench/fast-control/interference/lab-unattended/t1-scene.mjs',
  ]
  if (mode.labKind === 't1') return fixture03
  if (mode.labKind === 'guard05' || mode.labKind === 'focus') return [
    ...fixture03,
    'fast-control/guard/policy.mjs',
    'bench/fast-control/lab/guard05-contract.mjs',
    'bench/fast-control/lab/guard05-verdict.mjs',
    'bench/fast-control/lab/pair-scene.mjs',
    'bench/fast-control/lab/prepared-a.mjs',
    ...(mode.v030Focus ? ['bench/fast-control/lab/focus-scene.mjs', 'bench/fast-control/lab/focus-verdict.mjs']
      : ['bench/fast-control/lab/guard05-scene.mjs']),
  ]
  throw new Error('unregistered v030 labKind')
}

export function scenario(feature) {
  if (feature === 'v030-form-v022') return { partition: 'v030-lab', keyboard: false, plus: true, v030: true, labKind: 'form', backendRevision: v030Backends.v022 }
  if (feature === 'v030-form-integration') return { partition: 'v030-lab', keyboard: false, plus: true, v030: true, labKind: 'form', backendRevision: v030Backends.integration }
  if (feature === 'v030-t1-v022') return { partition: 'v030-lab', keyboard: false, plus: true, v030: true, v030T1: true, labKind: 't1', backendRevision: v030Backends.v022 }
  if (feature === 'v030-guard05') return { partition: 'v030-lab', keyboard: false, plus: true, v030: true, v030Guard05: true, labKind: 'guard05', backendRevision: v030Backends.guard05 }
  if (feature === 'v030-focus-xproc') return { partition: 'v030-lab', keyboard: false, plus: true, v030: true, v030Focus: true, labKind: 'focus', backendRevision: v030Backends.focus }
  if (feature === 'v030-focus-prepared') return { partition: 'v030-lab', keyboard: false, plus: true, v030: true, v030Focus: true, preparedA: true, labKind: 'focus', backendRevision: v030Backends.focus }
  if (feature === 'v030-button-prepared') return { partition: 'v030-lab', keyboard: false, plus: true, v030: true,
    v030Focus: true, preparedA: true, buttonMessage: true, labKind: 'focus', backendRevision: v030Backends.button }
  if (feature === 'v030-button-shell') return { partition: 'v030-lab', keyboard: false, plus: true, v030: true,
    v030Focus: true, shellWitness: true, buttonMessage: true, labKind: 'focus', backendRevision: v030Backends.shell }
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
