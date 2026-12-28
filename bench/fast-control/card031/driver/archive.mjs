// Pure source transfer only. No checkout, dependency install, build, provider start or VM route.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export const BASE = 'bff7c33cbc2b4c9ec2b13863939ba22319e03798'
const base = BASE
const card = 'bench/fast-control/card031'

export function archivePlan(revision, { repo, commonDir, branch, head, mergeBase }) {
  assert.match(revision, /^[0-9a-f]{40}$/)
  assert.equal(resolve(commonDir), join(repo, '.git'), 'expected the main checkout')
  assert.equal(branch, 'main')
  assert.equal(head, revision, 'specify the full reviewed HEAD commit')
  assert.equal(mergeBase, base, 'not descended from BASE')
  return ['archive', '--format=tar', revision, '--', 'package.json', 'package-lock.json', 'LICENSE',
    'cordis.patch.yml', 'icon.svg', 'dev/cua-mcp.patch.yml', 'locale', 'scripts', 'fast-control',
    'upstream/computer-use/cua-windows', card, 'bench/rc4/host/guard.mjs',
    'bench/harness/desktop.mjs', 'bench/rc4/host/runtime.mjs',
    'bench/fast-control/forms-host/window.mjs', 'bench/fast-control/forms/receipt.mjs',
    'bench/rc4/host/plus.mjs', 'bench/rc4/host/scenarios.mjs', 'bench/rc4/abba/plan.mjs',
    'bench/fast-control/end-to-end031']
}

export function exportMain(revision) {
  const repo = realpathSync(resolve(import.meta.dirname, '../../../..'))
  assert.equal(realpathSync(process.cwd()), repo)
  const git = (...args) => execFileSync('git', args, { cwd: repo, windowsHide: true, encoding: 'utf8' }).trim()
  assert.equal(realpathSync(git('rev-parse', '--show-toplevel')), repo)
  const head = git('rev-parse', 'HEAD')
  const command = archivePlan(revision, { repo, head, branch: git('branch', '--show-current'),
    commonDir: git('rev-parse', '--path-format=absolute', '--git-common-dir'), mergeBase: git('merge-base', base, head) })
  for (const file of ['driver/archive.mjs', 'driver/driver.mjs', 'driver/program.mjs', 'driver/session.mjs',
    'driver/guest.mjs', 'driver/probe.ps1', 'target/Card031.cs', 'receipt.mjs', 'host/entry.mjs']) {
    git('cat-file', '-e', `${revision}:${card}/${file}`)
  }
  git('diff', '--quiet', revision, '--', card, 'bench/fast-control/end-to-end031', 'bench/rc4', 'bench/harness/desktop.mjs')
  const data = execFileSync('git', command, { cwd: repo, windowsHide: true, maxBuffer: 128 * 1024 * 1024 })
  const output = mkdtempSync(join(tmpdir(), 'card031-'))
  const manifest = { revision, base, archive: createHash('sha256').update(data).digest('hex'), inputs: command.slice(4) }
  writeFileSync(join(output, 'source.tar'), data, { flag: 'wx' })
  writeFileSync(join(output, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' })
  return { output, ...manifest }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  assert.equal(process.argv.length, 3, 'expected full reviewed HEAD commit')
  console.log(JSON.stringify(exportMain(process.argv[2])))
}
