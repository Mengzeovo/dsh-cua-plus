import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { archivePlan, BASE } from './archive.mjs'

test('export only a named current main commit descending from BASE; never build or switch a checkout', () => {
  const repo = resolve('.'), revision = 'e'.repeat(40)
  const state = { repo, commonDir: join(repo, '.git'), branch: 'main', head: revision,
    mergeBase: BASE }
  assert.equal(BASE, 'bff7c33cbc2b4c9ec2b13863939ba22319e03798')
  const command = archivePlan(revision, state)
  assert.deepEqual(command.slice(0, 4), ['archive', '--format=tar', revision, '--'])
  for (const name of ['bench/fast-control/card031', 'fast-control', 'upstream/computer-use/cua-windows',
    'bench/harness/desktop.mjs', 'bench/rc4/host/runtime.mjs', 'bench/rc4/host/plus.mjs', 'bench/rc4/host/scenarios.mjs', 'bench/rc4/abba/plan.mjs',
    'bench/fast-control/end-to-end031']) {
    assert.ok(command.includes(name))
  }
  for (const wrong of [{ branch: 'dev' }, { head: 'f'.repeat(40) },
    { mergeBase: '04b91fe1e4a2c9a15717e666e2e009f4da69fcf5' }, { mergeBase: revision }, { commonDir: repo }]) {
    assert.throws(() => archivePlan(revision, { ...state, ...wrong }))
  }
  assert.throws(() => archivePlan('HEAD', { ...state, head: 'HEAD' }))
})
