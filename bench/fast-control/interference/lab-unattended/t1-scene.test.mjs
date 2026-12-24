import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import childProcess from 'node:child_process'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { PassThrough } from 'node:stream'
import { tokenHash } from './t1-guard.mjs'
import { runT1 } from './t1-scene.mjs'
import { scenario, v030ExtraSources } from '../../../rc4/host/scenarios.mjs'

// Exercise the full scene, including close and final receipt assembly, without any real process or desktop.
test('T1 关窗后仍可汇总双窗、两次收件和独立确认事件', async t => {
  const windows = new Map(), closed = []
  t.mock.method(fs, 'mkdirSync', () => {})
  t.mock.method(childProcess, 'spawnSync', () => ({ status: 0 }))
  t.mock.method(childProcess, 'spawn', (_exe, [name, title]) => {
    const role = name.toUpperCase(), pid = role === 'A' ? 101 : 202, windowHwnd = pid + 1000
    const stdout = new PassThrough()
    let seq = 0
    const emit = (field, via, props = {}) => stdout.write(JSON.stringify({ role, pid, windowHwnd, field, via, seq: ++seq, ...props }) + '\n')
    windows.set(role, { title, windowId: String(windowHwnd), emit })
    queueMicrotask(() => emit('ready', 'Shown'))
    return { pid, stdout, stderr: new PassThrough(), exitCode: null, kill() {
      closed.push(role); this.exitCode = 0; stdout.end()
    } }
  })
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports() })
  syncBuiltinESMExports()
  const reply = data => ({ text: JSON.stringify(data) })
  let last = '', confirmations = 0
  const cua = { async run(code, label) {
    const binding = label.match(/window ([AB])\b/)
    if (binding) return reply(windows.get(binding[1]))
    if (label.startsWith('screenshot-')) return { content: [{ type: 'image', mimeType: 'image/png', data: 'offline' }] }
    if (label.startsWith('observe-')) {
      const tree = label.startsWith('observe-a') ? 'A\nautomationId="textA"' : 'B\nautomationId="textB" ' + last
      return reply({ tree, treeReadAt: Date.now() })
    }
    const b = windows.get('B')
    if (label.startsWith('B setValue')) {
      last = code.match(/v030t1-[a-f0-9]+-(?:one|two)-[a-f0-9]+/)[0]
      b.emit('textB', 'TextChanged', { valueHash: tokenHash(last) })
    } else {
      assert.match(label, /^B invoke/)
      b.emit('submitB', 'Click', { value: String(++confirmations) })
    }
    return reply({ root: 'B', treeReadAt: Date.now(), res: { dispatched: true, foregroundChanged: false } })
  } }
  const feature = 'v030-t1-v022', receipt = { feature, build: scenario(feature) }
  await runT1({ cua, id: 'rc4-12345678-abcd', receipt, recheck() {}, trackFixtures() {} })
  assert.deepEqual(closed, ['A', 'B'])
  assert.equal(receipt.t1.windows.A.windowId, '1101')
  assert.equal(receipt.t1.windows.B.windowId, '1202')
  assert.equal(receipt.t1.tokens[1], last)
  assert.equal(receipt.t1.receipts.filter(r => r.via === 'Click').length, 2)
  assert.equal(receipt.t1.safety.t1CompleteSafetyPass, false)
})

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
