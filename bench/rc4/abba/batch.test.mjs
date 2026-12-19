import assert from 'node:assert/strict'
import test from 'node:test'
import { next, prepare, review } from './batch.mjs'

const driver = 'b'.repeat(40)
test('预先登记十二个独立运行 ID；不能拿空回执、历史回执或重复轮次补齐 69 项', () => {
  const batch = prepare(driver, 'a'.repeat(40))
  assert.equal(new Set(batch.slots.map(s => s.id)).size, 12)
  const empty = review(batch, [])
  assert.equal(empty.complete, false)
  assert.equal(empty.runs.length, 12)
  assert.deepEqual(empty.runs[0].missing05, ['05-user-active-100', '05-user-active-300', '05-user-active-800'])
  assert.deepEqual(empty.comparisons, {})
  const other = prepare(driver, 'a'.repeat(40))
  assert.throws(() => review(batch, [{ id: other.slots[0].id }]), /unexpected/)
  assert.throws(() => review(batch, [batch.slots[0], batch.slots[0]]), /duplicate/)
  const reordered = structuredClone(batch)
  reordered.slots.reverse()
  assert.throws(() => review(reordered, []))
})

test('保留失败轮次实际叶名；缺证、错误宿主都不能计算比值', () => {
  const batch = prepare(driver)
  const id = batch.slots[0].id
  const leaf = { kind: 'test', file: '01-form-fill.test.mjs', suite: '1 个字段',
    name: 'setValue 填一个字段后，网页收到这个值', status: 'skip', ms: 0 }
  const broken = { id, ok: false, guest: { test: { stdout: JSON.stringify(leaf), exit: 1 }, dsh: '0.3.0-rc.2' } }
  const result = review(batch, [broken])
  assert.deepEqual(result.runs[0].audit.actual, ['01-form-1-setValue'])
  assert.deepEqual(result.runs[0].audit.invalid, [leaf])
  assert.ok(result.runs[0].error)
  assert.equal(result.complete, false)
  assert.deepEqual(result.comparisons, {})
})

test('退出码为零但只有汇总，没有具体测试、独立宿主或探针，仍不可比较', () => {
  const batch = prepare(driver, 'a'.repeat(40))
  const empty = batch.slots.map(slot => ({ ...slot, ok: true, guest: { test: { stdout: '', exit: 0 } } }))
  const result = review(batch, empty)
  assert.ok(result.runs.every(r => r.error && r.missing05.length === 3))
  assert.equal(result.complete, false)
  assert.deepEqual(result.comparisons, {})
})

test('按配对顺序只返回下一项，不跳过失败或未完成的清理', () => {
  const batch = prepare(driver)
  assert.deepEqual(next(batch, []).slot, batch.slots[0])
  assert.equal(next(batch, []).source, 'builtin')
  assert.throws(() => next(batch, [{ id: batch.slots[1].id }]), /order/)
  assert.throws(() => next(batch, [{ id: batch.slots[0].id, ok: false }]), /stop/)
})

test('正式第一步也须预先封存三版唯一构建，不能用首轮回执代替', () => {
  const batch = prepare(driver, 'a'.repeat(40))
  assert.throws(() => next(batch, []), /artifact/)
})
