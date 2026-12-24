import assert from 'node:assert/strict'
import test from 'node:test'
import { join, resolve } from 'node:path'
import { scenario, requireV030Branch, v030EvidenceDir } from './scenarios.mjs'
import { buildRevision } from './plus.mjs'

export const V022_PLUS = 'e417c971cffff76ce776121b6bb4977cb0375591'
export const INT_PLUS = '7cfea443047494e2ab0e01fdce6f4de2e0fa2782'
export const DRIVER_HEAD = 'a'.repeat(40)

test('v030 模式封闭登记：Plus 锁定完整 Git 修订，不用 v022 分支名或 clean-head', () => {
  assert.deepEqual(scenario('v030-form-v022'), {
    partition: 'v030-lab', keyboard: false, plus: true, v030: true, labKind: 'form', backendRevision: V022_PLUS,
  })
  assert.deepEqual(scenario('v030-form-integration'), {
    partition: 'v030-lab', keyboard: false, plus: true, v030: true, labKind: 'form', backendRevision: INT_PLUS,
  })
  assert.deepEqual(scenario('v030-t1-v022'), {
    partition: 'v030-lab', keyboard: false, plus: true, v030: true, v030T1: true, labKind: 't1', backendRevision: V022_PLUS,
  })
  for (const feature of ['v030-form-v022', 'v030-form-integration', 'v030-t1-v022']) {
    const mode = scenario(feature)
    assert.equal(buildRevision(mode.backendRevision, DRIVER_HEAD), mode.backendRevision)
    assert.notEqual(mode.backendRevision, DRIVER_HEAD)
  }
  for (const bad of ['v030-form-v022 ', 'v030-form-v022 --ref main', 'v030-form', 'v030-t1', 'v030-t1-v022 --script x', V022_PLUS]) {
    assert.throws(() => scenario(bad))
  }
  for (const ref of ['fix/v022-rc4-com', 'v0.2.2', 'v022', 'e417c97', V022_PLUS.slice(0, 12), '7cfea44', 'main', 'HEAD']) {
    assert.throws(() => buildRevision(ref, DRIVER_HEAD))
  }
  assert.throws(() => buildRevision('b'.repeat(40), DRIVER_HEAD))
})

test('v030 发起分支仅限干净的 v030 在审分支与集成分支，拒绝 main、rc4 分支、标签和提交号', () => {
  for (const ok of ['integration/v030-fast-control', 'v030/lab-unattended', 'v030/review-fixes']) {
    assert.doesNotThrow(() => requireV030Branch(ok))
  }
  for (const bad of ['main', 'master', 'HEAD', 'integration/rc4-sync', 'fix/v022-rc4-com', 'rc4/t04', 'v030/', 'v030/Up Case', 'v030/has space', 'v030/bad..dot', INT_PLUS, '', null, undefined]) {
    assert.throws(() => requireV030Branch(bad), String(bad))
  }
})

test('v030 证据目录只在主树 v0.3.0 evidence/lab 下独立运行 ID', () => {
  const main = resolve('D:/main-tree')
  const id = 'rc4-12345678-abcd'
  const dir = v030EvidenceDir(main, scenario('v030-form-v022'), id)
  assert.equal(dir, join(main, '.scratch/v0.3.0-fast-control/evidence/lab', id))
  assert.equal(v030EvidenceDir(main, scenario('v030-t1-v022'), id), dir)
  for (const badId of ['rc4-12345678-abcd/../evil', 'other-12345678-abcd', 'rc4-123', '']) {
    assert.throws(() => v030EvidenceDir(main, scenario('v030-form-v022'), badId))
  }
  assert.throws(() => v030EvidenceDir(main, scenario('builtin-native'), id))
})
