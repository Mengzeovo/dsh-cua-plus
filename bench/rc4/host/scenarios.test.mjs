import assert from 'node:assert/strict'
import test from 'node:test'
import { scenario } from './scenarios.mjs'
import { buildRevision } from './plus.mjs'

test('后端导出只接受 V、01 或内部显式选用的干净当前检出，不接受外来修订', () => {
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
  ]) {
    assert.deepEqual(scenario(feature), { partition, keyboard, plus, backendRevision })
  }
  for (const invalid of [undefined, 'HEAD', '05', 'abba-B-native/', 'abba-V-native --patch test', source]) {
    assert.throws(() => scenario(invalid))
  }
})
