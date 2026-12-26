import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

for (const mode of ['ptc', 'dedicated']) {
  test(`offline rc.4: cua_fast_form via ${mode} preserves scoped CUA and returns no tree`, t => {
    const electron = process.env.DSH_NODE_EXECUTABLE || process.env.DSH_ELECTRON_EXECUTABLE
    if (!electron || !process.env.DSH_INSTALL_DIR) return t.skip('DSH installation anchors unavailable')
    const run = spawnSync(electron, ['--expose-internals', fileURLToPath(new URL('worker.mjs', import.meta.url)), mode], {
      windowsHide: true, timeout: 30000, encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    })
    assert.equal(run.status, 0, [run.error, run.stderr, run.stdout].join('\n'))
    assert.match(run.stdout, /offline form passed/)
  })
}
