import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const BASE_REV = 'bff7c33cbc2b4c9ec2b13863939ba22319e03798'
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')

function parseArgs(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i += 2) {
    if (!argv[i].startsWith('--')) throw new Error('Unexpected argument: ' + argv[i])
    const key = argv[i].slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase())
    assert.ok(['pairs', 'warmup', 'outFile', 'baselineForms', 'baselineRev', 'afterForms'].includes(key) && argv[i + 1])
    out[key] = argv[i + 1]
  }
  return out
}

export function exportBaseline(rev = BASE_REV) {
  const tmp = mkdtempSync(join(tmpdir(), 'rt031-base-'))
  const tarPath = join(tmp, 'base.tar')
  const archive = spawnSync('git', ['archive', '--format=tar', '--output=' + tarPath, rev, 'fast-control'], { cwd: root, encoding: 'utf8' })
  if (archive.status !== 0) throw new Error('git archive failed: ' + archive.stderr)
  mkdirSync(join(tmp, 'src'))
  const extract = spawnSync('tar', ['-xf', tarPath, '-C', join(tmp, 'src')], { encoding: 'utf8' })
  if (extract.status !== 0) throw new Error('tar extract failed: ' + extract.stderr)
  return { rootDir: join(tmp, 'src'), formsDir: join(tmp, 'src', 'fast-control', 'forms'), cleanup: () => { if (existsSync(tmp)) rmSync(tmp, { recursive: true, force: true }) } }
}

export function measure({ baselineForms, afterForms, baselineRev = BASE_REV, pairs = 40, warmup = 10, outFile }) {
  let exported, baseline = baselineForms && resolve(baselineForms)
  if (!baseline) { exported = exportBaseline(baselineRev); baseline = exported.formsDir }
  try {
    const worker = join(root, 'bench', 'fast-control', 'roundtrip031', 'worker.mjs')
    const collect = mode => {
      const run = spawnSync(process.execPath, [worker, '--mode', mode, '--forms-before', baseline, '--forms-after', resolve(afterForms || join(root, 'fast-control', 'forms')), '--pairs', String(pairs), '--warmup', String(warmup)],
        { cwd: root, encoding: 'utf8', timeout: 120000, maxBuffer: 16 * 1024 * 1024 })
      if (run.status !== 0) throw run.error || new Error('worker failed: ' + run.stderr)
      return JSON.parse(run.stdout)
    }
    const report = collect('count')
    const timing = collect('timing')
    assert.deepEqual(timing.hashes, report.hashes)
    for (const [kind, { pairs }] of Object.entries(timing.results)) report.summary[kind].timing = pairs
    report.baselineRev = baselineForms ? null : baselineRev
    delete report.formsBefore
    delete report.formsAfter
    if (outFile) {
      mkdirSync(dirname(resolve(outFile)), { recursive: true })
      writeFileSync(resolve(outFile), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' })
    }
    return report
  } finally {
    exported?.cleanup()
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opts = parseArgs(process.argv.slice(2))
  const report = measure(opts)
  const lines = []
  for (const [kind, s] of Object.entries(report.summary)) {
    lines.push(`${kind}: outcome=${s.after.sample.outcome}/${s.after.sample.reason} captionKey ${s.before.captionKeyCalls.toFixed(0)} -> ${s.after.captionKeyCalls.toFixed(0)} | normChars ${s.before.normChars.toFixed(0)} -> ${s.after.normChars.toFixed(0)} | identicalCounts=${s.countsIdenticalAcrossAllPairs}`)
  }
  console.log(lines.join('\n'))
}
