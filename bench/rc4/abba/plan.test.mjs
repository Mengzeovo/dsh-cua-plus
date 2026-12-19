import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import { nativeSource, plan } from './plan.mjs'

test('双基线各三轮显式选择 01–08 共 23 项；常规入口永不分派 05', () => {
  const jobs = plan()
  assert.equal(jobs.map(j => j.variant).join(''), 'ABBAABVBBVVB')
  assert.deepEqual(jobs.map(j => j.round), [1, 1, 2, 2, 3, 3, 1, 1, 2, 2, 3, 3])
  const files = readdirSync(new URL('../../cases/', import.meta.url)).filter(n => n.endsWith('.test.mjs')).sort()
  for (const job of jobs) {
    assert.deepEqual(job.expected.map(s => s.file), files)
    assert.deepEqual(job.expected.map(s => s.tests.length), [3, 3, 4, 4, 3, 3, 2, 1])
    assert.deepEqual(job.regular, files.filter(n => !n.startsWith('05-')))
    assert.equal(job.backendRevision.slice(0, 8), { A: '22a53e17', V: '064a2dcc', B: '7cc40ad1' }[job.variant])
    assert.equal(job.mode, 'calibration')
  }
})

test('正式计划显式绑定冻结候选；演练修订不可充作冻结', () => {
  const frozen = 'c'.repeat(40)
  const official = plan(frozen)
  assert.equal(official[1].mode, 'formal')
  assert.equal(official[1].backendRevision, frozen)
  assert.equal(official[6].backendRevision, '064a2dccbfe2549488f9dbcac8f3277f465eb12b')
  for (const rev of [plan()[1].backendRevision, plan()[0].backendRevision, plan()[6].backendRevision, 'HEAD', '']) {
    assert.throws(() => plan(rev))
  }
})

test('三种冒烟入口只选择固定源码，不接收任意路径或未登记后端', () => {
  assert.deepEqual(nativeSource('abba-A-native'), { variant: 'A', backendRevision: '22a53e17f6b4c38096bfa655da76c46f2f9887b3', plus: false })
  assert.equal(nativeSource('abba-V-native').backendRevision, '064a2dccbfe2549488f9dbcac8f3277f465eb12b')
  assert.equal(nativeSource('abba-B-native').backendRevision, '7cc40ad1df02a3c6305cb5eb20ca5eb8759b9fb9')
  for (const feature of ['abba-B', 'abba-X-native', 'abba-A-native/../native', 'plus-keyboard', '05']) {
    assert.throws(() => nativeSource(feature))
  }
})
