import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { runT1 } from './t1-scene.mjs'
import { scenario, v030ExtraSources } from '../../../rc4/host/scenarios.mjs'

test('t1-scene 导出 runT1 且语法有效、仅使用公开后台/观察方法与测试靶子', () => {
  assert.equal(typeof runT1, 'function')
  const url = new URL('./t1-scene.mjs', import.meta.url)
  const p = fileURLToPath(url)
  assert.equal(spawnSync(process.execPath, ['--check', p], { encoding: 'utf8' }).status, 0)
  const src = readFileSync(p, 'utf8')
  for (const bad of ['.click(', '.typeText(', '.pressKey(', '.activate(', '.show(', '.sendKeyEvent(', '.mouseMove(', '.toggleMouse(', '.drag(', '.scroll(', 'startJiggle', 'DSH_CUA_ALLOW_INPUT', 'paste(', 'setClipboard']) {
    assert.ok(!src.includes(bad), 't1-scene must not contain ' + bad)
  }
})

test('guest.mjs 与 verify.mjs 以同步方式路由并复核 T1，原 03 execute 仍硬禁用', async () => {
  const guest = readFileSync(new URL('../../../rc4/host/guest.mjs', import.meta.url), 'utf8')
  const verify = readFileSync(new URL('../../../rc4/host/verify.mjs', import.meta.url), 'utf8')
  assert.ok(guest.includes('trackFixtures'))
  assert.ok(guest.includes('dsh-cua-fixture03'))
  assert.match(guest, /mode\.v030T1\s*\?/)
  assert.ok(verify.includes('checkT1Run('))
  assert.ok(!verify.includes('await import(\'../fast-control/interference/lab-unattended/t1-guard.mjs\')'), '同步 runGuest 内不得动态 await import')
  for (const f of v030ExtraSources(scenario('v030-t1-v022'))) {
    assert.ok(readFileSync(new URL('../../../../' + f, import.meta.url), 'utf8').length > 0, f + ' must exist')
    const ls = spawnSync('git', ['ls-files', '--error-unmatch', f], { cwd: fileURLToPath(new URL('../../../../', import.meta.url)), encoding: 'utf8' })
    assert.equal(ls.status, 0, f + ' must be tracked in git')
  }
  const lab = await import('../lab.mjs')
  assert.throws(() => lab.parseLabRequest(['execute']), /硬禁用/)
  await assert.rejects(() => lab.executeLab(), /硬禁用/)
})
