import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { plan, regularCommand } from './plan.mjs'
import { extract, inventory } from './suite.mjs'

test('实跑按叶子名称与文件逐个核验，不以行数代替；拒绝缺项、互换、跳过和测试失败', () => {
  const job = plan()[0]
  const leaf = { file: '01-form-fill.test.mjs', suite: '1 个字段', name: 'setValue 填一个字段后，网页收到这个值', status: 'pass', ms: 10 }
  const audit = rows => inventory(rows)
  const partial = audit([leaf])
  assert.equal(partial.expected.length, 23)
  assert.deepEqual(partial.passed, ['01-form-1-setValue'])
  assert.deepEqual(partial.missing.filter(x => x.startsWith('05-')), ['05-user-active-100', '05-user-active-300', '05-user-active-800'])
  for (const change of [{ status: 'skip' }, { status: 'fail' }, { status: 'todo' }, { ms: null }, { file: job.regular[1] }, { name: 'other' }]) {
    const x = audit([{ ...leaf, ...change }])
    assert.deepEqual(x.passed, [])
    assert.equal(x.invalid.length, 1)
  }
  assert.ok(audit([leaf, leaf]).invalid.length)
})

// Historical rows test file-format decoding only. Not identities, evidence, or timing results.
test('读取真实存档的 22 条指标，拒绝缺行、空样本、错目标、能力丢失与异常值', () => {
  const dir = new URL('../../results/baseline-vm/', import.meta.url)
  const rows = readdirSync(dir).filter(f => f.endsWith('.json')).map(f => JSON.parse(readFileSync(new URL(f, dir))))
  const metrics = extract(rows)
  assert.deepEqual(metrics['02-list-100.read'], [rows.find(r => r.caseId === '02-list-100').attempts.at(-1).ms])
  assert.equal(metrics['03-dynamic-500-diff.reaction'].length, 5)
  for (const [id, key, value] of [[ '01-form-50-setValue', 'correct', 49 ], ['02-list-100', 'target', 'item-90'],
    ['03-dynamic-500-diff', 'rounds', []], ['06-screenshot-480x360', 'shots', []], ['07-parallel-shared', 'n', 9],
    ['05-user-active-100', 'rows', []], ['08-drag', 'rows', []]]) {
    const copy = structuredClone(rows)
    copy.find(r => r.caseId === id)[key] = value
    assert.throws(() => extract(copy), { name: 'AssertionError' })
  }
  const bad = structuredClone(rows)
  bad.find(r => r.caseId === '04-matrix-chromium').rows[1].effective = false
  assert.throws(() => extract(bad))
  assert.throws(() => extract(rows.slice(1)))
  assert.throws(() => extract([...rows, rows[0]]))
})

describe('独立套件入口', () => {
  test('常规命令固定 7 个文件和串行执行，排除用户活动模拟及默认子集', () => {
    const args = regularCommand()
    assert.ok(args.includes('--test-concurrency=1'))
    assert.deepEqual(args.filter(s => s.endsWith('.test.mjs')).map(s => s.slice(6, 8)), ['01', '02', '03', '04', '06', '07', '08'])
  })
})
