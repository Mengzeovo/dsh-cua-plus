import assert from 'node:assert/strict'

// Same nearest-rank p50 as harness/results, but never round before screening.
function median(xs, minimum) {
  assert.ok(Array.isArray(xs) && xs.length >= minimum, `need ${minimum} valid samples`)
  for (const x of xs) assert.ok(Number.isFinite(x) && x >= 0, 'invalid elapsed time')
  return xs.toSorted((a, b) => a - b)[Math.floor((xs.length - 1) / 2)]
}

export function compare(baseline, pairs, minimum = 30) {
  assert.ok(baseline === 'A' || baseline === 'V')
  assert.equal(pairs.length, 3)
  const rounds = pairs.map(({ control, candidate }) => ({
    control: median(control, minimum), candidate: median(candidate, minimum),
    controlN: control.length, candidateN: candidate.length,
  }))
  const control = median(rounds.map(r => r.control), 3)
  const candidate = median(rounds.map(r => r.candidate), 3)
  assert.ok(rounds.every(r => r.control > 0), 'zero denominator')
  const slower = rounds.filter(r => r.candidate > r.control).length
  const delta = candidate - control
  const review = baseline === 'V' && slower >= 2 && candidate * 10 > control * 11 && delta > 2
  return { baseline, rounds, control, candidate, ratio: candidate / control, delta, slower, review }
}

// Only compare like-for-like metrics. A failed control or changed capability blocks the comparison.
export function paired(runs) {
  assert.equal(runs.length, 12)
  const keys = Object.keys(runs[0].metrics).sort()
  assert.ok(keys.length)
  for (const run of runs) {
    assert.ok(!run.error)
    assert.deepEqual(Object.keys(run.metrics).sort(), keys)
    assert.deepEqual(run.effects, runs[0].effects, 'matrix results not equivalent')
  }
  const output = {}
  for (const key of keys) {
    const minimum = ['listApps', 'getState', 'showDiff'].includes(key) ? 30 : 1
    const ratio = baseline => compare(baseline, [1, 2, 3].map(round => {
      const take = variant => runs.find(r => r.baseline === baseline && r.round === round && r.variant === variant).metrics[key]
      return { control: take(baseline), candidate: take('B') }
    }), minimum)
    const a = ratio('A'), v = ratio('V')
    output[key] = { 'B/A': a, 'B/V': v, reversal: v.control < a.control && a.candidate > a.control }
  }
  return output
}
