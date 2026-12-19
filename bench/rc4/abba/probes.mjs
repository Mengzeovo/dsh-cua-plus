import assert from 'node:assert/strict'

// Read-only for offline consumers. Keep cold start, first discovery, prime and warmup in the raw report.
export function probeMetrics(p) {
  const valid = x => Number.isFinite(x) && x >= 0
  assert.ok([p.coldStartMs, p.first, p.warmup].every(valid))
  assert.equal(p.itemCount, 3000)
  assert.ok(p.discovery.length >= 31 && p.discovery.every(d => valid(d.getState) && valid(d.listApps) &&
    Number.isSafeInteger(d.count) && d.count > 0 && d.count === p.discovery[0].count))
  assert.ok(p.frames.every(f => typeof f.empty === 'boolean' && valid(f.ms)))
  const showDiff = p.frames.filter(f => f.empty).map(f => f.ms)
  assert.ok(showDiff.length >= 30 && p.frames.at(-1).empty, 'need 30 pure empty samples ending in reuse')
  assert.equal(p.dispatched, true)
  assert.deepEqual(p.events.map(e => [e.field, e.value, e.via]), [['pressed', 'item-2991', 'click']])
  const hot = p.discovery.slice(1)
  return { getState: hot.map(d => d.getState), listApps: hot.map(d => d.listApps), showDiff }
}

// Runs inside cua-mcp after harness/programs.selectWindow selected this fresh list fixture.
// Adapted from harness/probe-big and probe-diff-fastpath: no helper/private pipe or host applications.
async function sample(title) {
  if (!fx.info.title.includes(title)) throw new Error('wrong fixture')
  const discovery = []
  const ids = apps => JSON.stringify(apps.map(a => a.id).sort())
  let expected
  for (let i = 0; i <= 30; ++i) {
    const start = performance.now()
    const apps = await cua.listApps()
    const middle = performance.now()
    const state = await cua.getState()
    const end = performance.now()
    expected ??= ids(apps)
    if (!apps.some(a => a.id === fx.appId) || ids(apps) !== expected || ids(state.apps) !== expected) {
      throw new Error('discovery set changed')
    }
    discovery.push({ listApps: middle - start, getState: end - middle, count: apps.length })
  }
  const opts = { showDiff: true, maxElements: 10000, maxDepth: 60 }
  const read = async () => {
    const start = performance.now()
    const text = await fx.win.getAccessibilityTree(opts)
    return { ms: performance.now() - start, text }
  }
  const prime = await read()
  const itemCount = new Set(prime.text.match(/automationId="item-\d+"/g)).size
  if (itemCount !== 3000 || !prime.text.includes(title) || prime.text.includes('[truncated:')) throw new Error('incomplete tree')
  const target = fx.findControl(prime.text, { role: 'Button', automationId: 'item-2991' })
  await new Promise(r => setTimeout(r, 200))
  const warmup = await read()
  const frames = []
  for (let i = 0; i < 35; ++i) {
    const { ms, text } = await read()
    frames.push({ ms, empty: text === 'No UIA notifications received.', bytes: text.length })
  }
  globalThis.abbaTarget = target
  inspect(JSON.stringify({ title, discovery, first: prime.ms, itemCount, warmup: warmup.ms, frames }))
}

// Caller owns the verified, isolated connection, new startListFixture({items:3000}), browser and cleanup.
export async function measure({ cua, fixture, receipt, recheck, coldStartMs }) {
  assert.match(fixture.title, /^dsh-cua list 3000 [0-9a-f]+$/)
  assert.equal(fixture.events.length, 0)
  await recheck()
  const data = await cua.run(`await (${sample})(${JSON.stringify(fixture.title)})`, 'Measure stable list', 300_000)
  const p = receipt.probes = { ...JSON.parse(data.text.split('\n')[0]), coldStartMs }
  assert.equal(p.title, fixture.title)
  assert.ok(p.frames.at(-1).empty && p.frames.filter(f => f.empty).length >= 30)
  await recheck()
  const action = await cua.run('inspect(JSON.stringify(await fx.win.invoke(globalThis.abbaTarget)))', 'Confirm last reuse')
  const result = JSON.parse(action.text.split('\n')[0])
  p.dispatched = result.dispatched
  assert.notEqual(result.foregroundChanged, true)
  await fixture.waitForField('pressed', 3000)
  p.events = fixture.events
  probeMetrics(p)
}
