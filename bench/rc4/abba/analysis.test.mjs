import test from 'node:test'
import assert from 'node:assert/strict'
import { compare, paired } from './analysis.mjs'
import { plan } from './plan.mjs'
import { probeMetrics } from './probes.mjs'

const samples = ms => Array(30).fill(ms)
const pair = (v, b) => ({ control: samples(v), candidate: samples(b) })

test('用项目最近秩中位数，先轮内再三轮；对照缺失不产出优势', () => {
  const skew = [...Array(15).fill(20), ...Array(15).fill(100)]
  const pairs = [{ control: skew, candidate: samples(10) }, pair(5, 4), pair(50, 15)]
  assert.equal(compare('A', pairs).ratio, 0.5)
  assert.deepEqual(compare('A', pairs).rounds.map(r => r.control), [20, 5, 50])
  for (const bad of [[], Array(29).fill(1), samples(0), samples(NaN), samples(-1), null]) {
    assert.throws(() => compare('V', [{ control: bad, candidate: samples(1) }, ...pairs.slice(1)]))
  }
  assert.throws(() => compare('A', pairs.slice(0, 2)))
})

test('仅在 V 同时越过三条复核线才标记，A 单独列比值', () => {
  const check = (v, b, last = pair(v, b)) => compare('V', [pair(v, b), pair(v, b), last])
  assert.equal(check(30, 33).review, false) // exactly 10%
  assert.equal(check(10, 12).review, false) // exactly 2 ms
  assert.equal(check(30, 33.01, pair(30, 1)).review, true)
  const oneSlower = compare('V', [pair(5, 5), pair(10, 25), pair(30, 30)])
  assert.equal(oneSlower.ratio, 2.5)
  assert.equal(oneSlower.review, false)
  assert.equal(compare('A', [pair(10, 15), pair(10, 15), pair(10, 15)]).review, false)
})

test('冷读、预热、稳定空帧和变化帧分列，最后一次复用后必须恰好命中一次', () => {
  const p = { coldStartMs: 3000, first: 700, warmup: 100, title: 'fixture', itemCount: 3000,
    discovery: Array.from({ length: 31 }, (_, i) => ({ listApps: i ? 4 : 300, getState: i ? 5 : 400, count: 3 })),
    frames: [{ empty: false, ms: 200 }, ...Array.from({ length: 30 }, () => ({ empty: true, ms: 1 }))],
    dispatched: true, events: [{ field: 'pressed', value: 'item-2991', via: 'click' }] }
  const m = probeMetrics(p)
  assert.deepEqual(m.showDiff, samples(1))
  assert.deepEqual(m.listApps, samples(4))
  assert.deepEqual(m.getState, samples(5))
  for (const bad of [{ events: [] }, { events: [...p.events, ...p.events] }, { dispatched: false },
    { frames: p.frames.slice(0, 30) }, { frames: p.frames.toReversed() }, { discovery: p.discovery.slice(1) },
    { frames: p.frames.map((x, i) => i === 2 ? { ...x, empty: false } : x) }]) {
    assert.throws(() => probeMetrics({ ...p, ...bad }))
  }
})

test('同一演算例严格分开两批 B，识别相对官方的反转，不使用失败耗时', () => {
  const runs = plan().map(({ baseline, variant, round }) => ({ baseline, variant, round, effects: [], metrics: {
    listApps: samples(variant === 'A' ? 20 : variant === 'V' ? 10 : baseline === 'A' ? 25 : 15),
  } }))
  const measured = paired(runs)
  assert.equal(measured.listApps['B/A'].ratio, 1.25)
  assert.equal(measured.listApps['B/V'].ratio, 1.5)
  assert.equal(measured.listApps.reversal, true)
  assert.equal(measured.listApps['B/V'].review, true)
  assert.throws(() => paired(runs.slice(1)))
  runs[0].error = 'control failed'
  assert.throws(() => paired(runs))
})
