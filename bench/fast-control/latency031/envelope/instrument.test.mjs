import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { instrumentTrials, instrumentHarness, createLoadTransform, targetRelativePaths } from './instrument.mjs'

const trialsSource = readFileSync(new URL('../../forms-host/trials.mjs', import.meta.url), 'utf8')
const harnessSource = readFileSync(new URL('../../forms-host/harness.mjs', import.meta.url), 'utf8')

function checkSyntax(source) {
  const nodeBin = process.versions.electron ? 'node' : process.execPath
  const r = spawnSync(nodeBin, ['--input-type=module', '--check'], { input: source, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
}

test('instruments real trials.mjs and harness.mjs once with syntax valid output', () => {
  const t = instrumentTrials(trialsSource)
  const h = instrumentHarness(harnessSource)
  for (const kind of ['module.body.start', 'case.pre.start', 'case.exec.start', 'case.exec.end', 'case.end', 'openHost.start', 'openHost.end', 'run.invoke.start', 'run.invoke.end', 'host.close.start', 'host.close.end', 'script.end', 'probes.load.start', 'probes.install.end']) {
    assert.ok(t.includes(`('${kind}'`), `missing ${kind} in instrumented trials`)
  }
  for (const kind of ['harness.body.start', 'harness.tla.end', 'release.block.start', 'scope.dispose.start', 'scope.dispose.end', 'runtime.dispose.start', 'runtime.dispose.end']) {
    assert.ok(h.includes(`('${kind}'`), `missing ${kind} in instrumented harness`)
  }
  checkSyntax(t)
  checkSyntax(h)
  assert.throws(() => instrumentTrials(t), /already instrumented/)
  assert.throws(() => instrumentHarness(h), /already instrumented|Expected exactly one/)
})

test('fails closed on missing or duplicated anchor (no silent drift)', () => {
  const driftedMissing = trialsSource.replace("const { cases, options } = JSON.parse(readFileSync(0, 'utf8'))", "const other = 1")
  assert.throws(() => instrumentTrials(driftedMissing), /Expected exactly one/)
  const driftedDup = trialsSource + "\nconst bytes2 = value => Buffer.byteLength(JSON.stringify(value))" // different identifier; duplicate exact anchor below
  void driftedDup
  const dup = trialsSource + '\n' + 'const bytes = value => Buffer.byteLength(JSON.stringify(value))'
  assert.throws(() => instrumentTrials(dup), /Expected exactly one/)
  const dupH = harnessSource + '\nexport async function openHost(dedicated, retained = false) {}'
  assert.throws(() => instrumentHarness(dupH), /Expected exactly one/)
})

test('load transform only touches the two bench URLs and never overlaps probes targets', () => {
  const trialsUrl = 'file:///repo/bench/fast-control/forms-host/trials.mjs'
  const harnessUrl = 'file:///repo/bench/fast-control/forms-host/harness.mjs'
  const transform = createLoadTransform(trialsUrl, harnessUrl)
  const next = (url, ctx) => ({ format: 'module', source: Buffer.from(url === trialsUrl ? trialsSource : url === harnessUrl ? harnessSource : 'export const x = 1') })
  assert.deepEqual(targetRelativePaths.sort(), ['bench/fast-control/forms-host/harness.mjs', 'bench/fast-control/forms-host/trials.mjs'])
  for (const untouched of ['file:///repo/fast-control/forms/plugin.mjs', 'file:///repo/fast-control/forms/task.mjs', 'file:///host/dsh-ptc-runtime-node/index.js', 'file:///repo/bench/fast-control/latency031/probes.mjs']) {
    const out = transform(untouched, {}, next)
    assert.equal(out.source.toString(), 'export const x = 1')
  }
  assert.ok(transform(trialsUrl, {}, next).source.toString().includes('module.body.start'))
  assert.ok(transform(harnessUrl, {}, next).source.toString().includes('harness.tla.end'))
})

test('worker.mjs records wrapperEntryAt before any static import and uses no static imports', () => {
  const w = readFileSync(new URL('./worker.mjs', import.meta.url), 'utf8')
  const firstLine = w.split(/\r?\n/).find(l => l.trim() && !l.trim().startsWith('//'))
  assert.equal(firstLine.trim(), 'const wrapperEntryAt = performance.now()')
  assert.ok(!/^import\s/m.test(w), 'worker.mjs must not use static import declarations')
})
