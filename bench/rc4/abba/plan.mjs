// Pure plan: neither the legacy subset nor an executable command for the restricted fixture.
export const revisions = Object.freeze({
  A: '22a53e17f6b4c38096bfa655da76c46f2f9887b3',
  V: '064a2dccbfe2549488f9dbcac8f3277f465eb12b',
  B: '7cc40ad1df02a3c6305cb5eb20ca5eb8759b9fb9',
})

const suites = [
  ['01-form-fill', ['form-1-setValue', 'form-50-setValue', 'form-50-typeText']],
  ['02-long-list', ['list-100', 'list-1000', 'list-3000']],
  ['03-dynamic-button', ['dynamic-500-full', 'dynamic-500-diff', 'dynamic-3000-full', 'dynamic-3000-diff']],
  ['04-framework-matrix', ['matrix-chromium', 'matrix-winforms', 'matrix-winforms-dpi', 'matrix-wpf']],
  ['05-user-active', ['user-active-100', 'user-active-300', 'user-active-800']],
  ['06-screenshot-cost', ['screenshot-480x360', 'screenshot-1024x768', 'screenshot-1600x1000']],
  ['07-parallel-apps', ['parallel-shared', 'parallel-separate']],
  ['08-coordinate-drag', ['drag']],
].map(([name, keys]) => ({ file: `${name}.test.mjs`, tests: keys.map(k => `${name.slice(0, 2)}-${k}`) }))

export function plan(frozen) {
  const mode = frozen === undefined ? 'calibration' : 'formal'
  if (mode === 'formal' && (!/^[0-9a-f]{40}$/.test(frozen) || Object.values(revisions).includes(frozen))) {
    throw new Error('expected a distinct frozen candidate commit')
  }
  const sources = { ...revisions, B: frozen ?? revisions.B }
  const jobs = []
  for (const baseline of ['A', 'V']) {
    for (const round of [1, 2, 3]) {
      for (const variant of round === 2 ? ['B', baseline] : [baseline, 'B']) {
        const regular = suites.filter(s => !s.file.startsWith('05-')).map(s => s.file)
        jobs.push({ baseline, round, variant, mode, backendRevision: sources[variant],
          expected: structuredClone(suites), regular })
      }
    }
  }
  return jobs
}

if (import.meta.main) console.log(JSON.stringify(plan(process.argv[2]), null, 2))

// Arguments for the verified guest only, cwd=<isolated root>/bench. No user file list, patch or glob.
export function regularCommand() {
  return ['--test', '--test-concurrency=1', '--test-reporter=./rc4/abba/reporter.mjs',
    ...plan()[0].regular.map(file => 'cases/' + file)]
}

export function nativeSource(feature) {
  const variant = Object.keys(revisions).find(v => feature === `abba-${v}-native`)
  if (!variant) throw new Error('unsupported calibration scenario')
  return { variant, backendRevision: revisions[variant], plus: variant !== 'A' }
}
