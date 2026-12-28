import assert from 'node:assert/strict'

// Pure in-memory source instrumentation for bench modules ONLY.
// Disjoint from latency031/probes.mjs (which targets ptc-runtime, forms/plugin.mjs, forms/task.mjs).
export const targetRelativePaths = [
  'bench/fast-control/forms-host/trials.mjs',
  'bench/fast-control/forms-host/harness.mjs',
]

function replaceOnce(source, anchor, build, label) {
  const count = source.split(anchor).length - 1
  assert.equal(count, 1, `Expected exactly one ${label} anchor, got ${count}`)
  return source.replace(anchor, () => build(anchor))
}

const M = "globalThis.__envelopeMark"

export function instrumentTrials(source) {
  assert.ok(!source.includes('__envelopeCaseIndex') && !source.includes('__envelopeProbesModule'), 'already instrumented trials.mjs')
  const steps = [
    ["const bytes = value => Buffer.byteLength(JSON.stringify(value))", a => M + "('module.body.start')\n" + a],
    ["async function run(host, cases, options, clock) {", a => a + "\n  " + M + "('run.start')"],
    ["  const { installFastForm } = await import('../../../fast-control/forms/plugin.mjs')", a => M + "('plugin.import.start')\n" + a + "\n  " + M + "('plugin.import.end')"],
    ["  clock?.loaded()", a => a + "\n  " + M + "('clock.loaded.end')"],
    ["  for (const entry of cases) {\n    const id = randomUUID()", () => "  for (let __envelopeCaseIndex = 0; __envelopeCaseIndex < cases.length; __envelopeCaseIndex++) {\n    const entry = cases[__envelopeCaseIndex]\n    " + M + "('cases.setup.end', { index: 0 })\n    " + M + "('case.pre.start', { index: __envelopeCaseIndex })\n    const id = randomUUID()"],
    ["    const start = performance.now()\n    current.started = start", a => "    " + M + "('case.exec.start', { index: __envelopeCaseIndex })\n" + a],
    ["    sample.wallMs = performance.now() - start", a => a + "\n    " + M + "('case.exec.end', { index: __envelopeCaseIndex })"],
    ["    if (clock && options.stream) process.stdout.write(JSON.stringify({ sample }) + '\\n')", a => a + "\n    " + M + "('case.end', { index: __envelopeCaseIndex })"],
    ["  base?.close()\n  subscription.close()", a => "  " + M + "('fixture.close.start')\n" + a + "\n  " + M + "('fixture.close.end')"],
    ["const { cases, options } = JSON.parse(readFileSync(0, 'utf8'))", a => M + "('stdin.read.start')\n" + a + "\n" + M + "('stdin.read.end')"],
    ["const clock = options.diagnostic ? (await import('../latency031/probes.mjs')).installProbes() : null", () => [
      M + "('probes.load.start')",
      "const __envelopeProbesModule = options.diagnostic ? await import('../latency031/probes.mjs') : null",
      M + "('probes.load.end')",
      "const clock = __envelopeProbesModule ? __envelopeProbesModule.installProbes() : null",
      M + "('probes.install.end')",
    ].join("\n")],
    ["const host = await openHost(process.argv[2] === 'dedicated', Boolean(clock && options.retained))", a => M + "('openHost.start')\n" + a + "\n" + M + "('openHost.end')"],
    ["  samples = await run(host, cases, options, clock)\n} finally {", a => "  " + M + "('run.invoke.start')\n" + a.replace("\n} finally {", "\n} finally {\n  " + M + "('run.invoke.end')")],
    ["  const release = await host.close(clock)", a => "  " + M + "('host.close.start')\n" + a + "\n  " + M + "('host.close.end', { releaseWallMs: release?.wallMs ?? null })"],
    ["if (!clock || !options.stream) process.stdout.write(JSON.stringify(samples))", a => a + "\n" + M + "('script.end')"],
  ]
  for (const [anchor, build] of steps) source = replaceOnce(source, anchor, build, anchor.slice(0, 40))
  return source
}

export function instrumentHarness(source) {
  const steps = [
    ["const requireHost = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'))", a => M + "?.('harness.body.start')\n" + a],
    ["export async function openHost(dedicated, retained = false) {", a => M + "?.('harness.tla.end')\n" + a],
    ["      let release\n      if (clock) {", a => "      " + M + "?.('release.block.start')\n" + a],
    ["      } else if (dedicated || retained) await root.ptcRuntime.release(agent)", a => a + "\n      " + M + "?.('release.block.end')"],
    ["      await scope.dispose()\n      await runtime.dispose()", () => [
      M + "?.('scope.dispose.start')",
      "await scope.dispose()",
      M + "?.('scope.dispose.end')",
      M + "?.('runtime.dispose.start')",
      "await runtime.dispose()",
      M + "?.('runtime.dispose.end')",
    ].join("\n      ")],
  ]
  for (const [anchor, build] of steps) source = replaceOnce(source, anchor, build, anchor.slice(0, 40))
  return source
}

// Build the load hook body. Only exact bench URLs are transformed.
export function createLoadTransform(trialsUrl, harnessUrl) {
  const map = new Map([[trialsUrl, instrumentTrials], [harnessUrl, instrumentHarness]])
  return (url, context, next) => {
    const loaded = next(url, context)
    if (!map.has(url)) return loaded
    const source = Buffer.from(loaded.source).toString('utf8')
    return { ...loaded, source: map.get(url)(source) }
  }
}
