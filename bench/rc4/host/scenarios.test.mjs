import assert from 'node:assert/strict'
import test from 'node:test'
import { scenario } from './scenarios.mjs'
import { buildRevision } from './plus.mjs'

test('后端导出只接受 V、01、07 或内部显式选用的干净当前检出，不接受外来修订', () => {
  const driver = 'e'.repeat(40)
  for (const name of ['abba-V-native', 'abba-B-native', 'plus-keyboard']) {
    const source = scenario(name).backendRevision
    assert.equal(buildRevision(source, driver), source)
  }
  assert.equal(buildRevision('clean-head', driver), driver)
  for (const source of [driver, 'main', '../evil', null, 'a'.repeat(40)]) assert.throws(() => buildRevision(source, driver))
  assert.throws(() => buildRevision('clean-head', 'HEAD'))
})

test('实验室仅允许已审查模式，后端、场景和证据分区彼此独立', () => {
  const source = '7cc40ad1df02a3c6305cb5eb20ca5eb8759b9fb9'
  for (const [feature, partition, keyboard, plus, backendRevision] of [
    ['builtin-native', '02', false, false, null], ['plus-keyboard', '03', true, true, source],
    ['abba-A-native', '11', false, false, '22a53e17f6b4c38096bfa655da76c46f2f9887b3'],
    ['abba-V-native', '11', false, true, '064a2dccbfe2549488f9dbcac8f3277f465eb12b'],
    ['abba-B-native', '11', false, true, source],
    ['plus-dpi', '10', false, true, source],
  ]) {
    assert.deepEqual(scenario(feature), { partition, keyboard, plus, backendRevision })
  }
  for (const invalid of [undefined, 'HEAD', '05', 'plus-dpi/', 'plus-dpi --patch bad', 'abba-B-native/', 'abba-V-native --patch test', source]) {
    assert.throws(() => scenario(invalid))
  }
})

import { requireKeyboardCandidate, requireV022Candidate } from './scenarios.mjs'
test('v0.2.2 候选场景仅限 fix/v022-rc4-com 分支，不放宽旧任务分支守卫', () => {
  assert.deepEqual(scenario('plus-uwp'), { partition: '09', keyboard: false, plus: true, uwp: true, v022: true, backendRevision: 'clean-head' })
  assert.deepEqual(scenario('v022-dpi'), { partition: '10', keyboard: false, plus: true, dpi: true, v022: true, backendRevision: 'clean-head' })
  assert.deepEqual(scenario('v022-native'), { partition: '12', keyboard: false, plus: true, v022: true, backendRevision: 'clean-head' })
  for (const name of ['v022-normal', 'v022-dispatch-probe', 'v022-buttons', 'v022-mixed', 'v022-pairs', 'v022-recipient']) {
    const mode = scenario(name)
    assert.equal(mode.partition, '13')
    assert.equal(mode.v022, true)
    assert.equal(mode.plus, true)
    assert.equal(mode.backendRevision, 'clean-head')
  }
  requireV022Candidate('fix/v022-rc4-com')
  for (const branch of ['main', 'rc4/t04', 'rc4/t08', 'integration/rc4-sync']) {
    assert.throws(() => requireV022Candidate(branch))
  }
})

test('05 仅限独立任务分支，不与 03 固定样本或 04 候选交叉使用', () => {
  const mode = { partition: '05', keyboard: true, plus: true, backendRevision: 'clean-head' }
  assert.deepEqual(scenario('enter-keyboard'), mode)
  assert.deepEqual(scenario('enter-recipient'), { ...mode, recipient: true })
  const files = ['bench/rc4/host/verify.mjs', 'upstream/computer-use/cua-windows/native/tests/Input.cs']
  requireKeyboardCandidate('rc4/t05', files, '05')
  for (const partition of ['04', '03', '05a', '11']) assert.throws(() => requireKeyboardCandidate('rc4/t05', files, partition))
  for (const branch of ['rc4/t04', 'main', 'rc4/t05-extra', 'integration/rc4-sync']) {
    assert.throws(() => requireKeyboardCandidate(branch, files, '05'))
  }
  assert.throws(() => requireKeyboardCandidate('rc4/t05', [...files, 'dev/cua-mcp.patch.yml'], '05'))
})

test('06 固定场景仅从本单干净检出构建，不放宽其他任务范围', () => {
  const mode = scenario('mouse-capture')
  assert.deepEqual(mode, { partition: '06', keyboard: true, plus: true, backendRevision: 'clean-head', mouse: true })
  const files = ['bench/rc4/mouse/scenario.mjs']
  requireKeyboardCandidate('rc4/t06', files, '06')
  assert.throws(() => requireKeyboardCandidate('rc4/t05', files, '05'))
  assert.throws(() => requireKeyboardCandidate('rc4/t06', [...files, 'dev/cua-mcp.patch.yml'], '06'))
  assert.throws(() => scenario('mouse-capture HEAD'))
})

test('任务 04 的候选必须来自已审查工作树及允许的差异', () => {
  const candidate = { partition: '04', keyboard: true, plus: true, backendRevision: 'clean-head' }
  assert.deepEqual(scenario('candidate-keyboard'), candidate)
  assert.deepEqual(scenario('candidate-recipient'), { ...candidate, recipient: true })
  const allowed = ['bench/rc4/keyboard/recipient.mjs', 'upstream/computer-use/cua-windows/native/entry/HeldInputs.cs']
  requireKeyboardCandidate('rc4/t04', allowed)
  for (const branch of ['main', 'integration/rc4-sync', '', 'rc4/t04-alt']) assert.throws(() => requireKeyboardCandidate(branch, allowed))
  for (const path of ['package.json', 'scripts/build.mjs', 'dev/cua-mcp.patch.yml', 'bench/rc4/abba/plan.mjs', 'upstream/computer-use/cua-windows/native/entry/Win32.csproj']) {
    assert.throws(() => requireKeyboardCandidate('rc4/t04', [...allowed, path]))
  }
})

test('06 永久回归锁定同一干净版，仅附带本单协议客户端和静态场景', () => {
  for (const feature of ['mouse-buttons', 'mouse-mixed', 'mouse-keyboard', 'mouse-pairs', 'mouse-recipient']) {
    const mode = scenario(feature)
    assert.equal(mode.partition, '06')
    assert.equal(mode.backendRevision, 'clean-head')
    assert.equal(mode.plus, true)
    requireKeyboardCandidate('rc4/t06', ['bench/harness/dsh-mcp.mjs'], mode.partition)
    for (const path of ['bench/harness/native-fixture.mjs', 'bench/rc4/mouse/../outside', 'package.json']) {
      assert.throws(() => requireKeyboardCandidate('rc4/t06', [path], mode.partition))
    }
  }
  assert.throws(() => scenario('mouse-pairs --patch alt'))
})

test('07 固定与候选拒投仅在隔离检出，真实业务和配对不得注入', () => {
  const fixed = scenario('dispatch-fixed')
  assert.deepEqual(fixed, { partition: '07', keyboard: true, mouse: true, plus: true, probe: true,
    backendRevision: '7cc40ad1df02a3c6305cb5eb20ca5eb8759b9fb9' })
  assert.deepEqual(scenario('dispatch-candidate'), { ...fixed, backendRevision: 'clean-head' })
  for (const name of ['business', 'buttons', 'mixed', 'pairs', 'recipient']) {
    const mode = scenario('dispatch-' + name)
    assert.equal(mode.partition, '07')
    assert.equal(mode.backendRevision, 'clean-head')
    assert.equal(mode.probe, undefined)
  }
  const files = ['bench/rc4/dispatch/Boundary.cs', 'bench/rc4/mouse/scenario.mjs']
  requireKeyboardCandidate('rc4/t07', files, '07')
  for (const name of ['dispatch-fixed HEAD', 'dispatch-candidate --patch', 'dispatch-script', 'dispatch-05']) {
    assert.throws(() => scenario(name))
  }
  for (const branch of ['rc4/t06', 'rc4/t07-extra', 'main']) {
    assert.throws(() => requireKeyboardCandidate(branch, files, '07'))
  }
  for (const path of ['bench/harness/dsh-mcp.mjs','dev/cua-mcp.patch.yml','bench/rc4/dispatch/../host/evil.mjs']) {
    assert.throws(() => requireKeyboardCandidate('rc4/t07', [...files, path], '07'))
  }
})

test('08 的固定七版只作对照，普通组合与 K/M 复跑使用未插桩 HEAD', () => {
  const prior = '1aba533faebd3dddbfcf394755cdbef2881f0cc1'
  assert.equal(buildRevision(scenario('partial-fixed').backendRevision, 'a'.repeat(40)), prior)
  for (const name of ['key', 'single', 'candidate', 'normal', 'buttons', 'mixed', 'pairs', 'recipient']) {
    const mode = scenario('partial-' + name)
    assert.equal(mode.partition, '08')
    assert.equal(mode.backendRevision, 'clean-head')
    assert.equal(!!mode.probe, ['key', 'single', 'candidate'].includes(name))
    assert.equal(!!mode.matrix, ['candidate', 'normal'].includes(name))
  }
  const files = ['bench/rc4/dispatch/PartialBoundary.cs', 'bench/rc4/mouse/Fixture.cs']
  requireKeyboardCandidate('rc4/t08', files, '08')
  assert.throws(() => requireKeyboardCandidate('rc4/t07', files, '08'))
  for (const name of ['partial-fixed ' + prior, 'partial-script', 'partial-05', 'partial-normal --patch']) assert.throws(() => scenario(name))
  for (const path of ['dev/cua-mcp.patch.yml', 'bench/harness/programs.mjs', 'bench/rc4/dispatch/../evil.mjs']) {
    assert.throws(() => requireKeyboardCandidate('rc4/t08', [...files, path], '08'))
  }
})
