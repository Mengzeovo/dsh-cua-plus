import assert from 'node:assert/strict'

export const version = '0.3.0-rc.4'
export const winBin = 'resources/app.asar.unpacked/dsh/node_modules/@deepseek-ai/dsh-cua-windows/native/bin/win-x64'
export const helper = winBin + '/dsh-cua-windows.exe'

// The interactive checks validate the session without using time since last input.
export function checkUnlockedDesktop(d) {
  assert.ok(d.sessionFlags === 1 && d.locked === false && d.logonUI === false, 'desktop locked or unknown')
}

function checkIdle(d) {
  assert.ok(Number.isSafeInteger(d.idleMs) && d.idleMs >= 2000, 'desktop active or idle unknown')
}

export function checkDesktop(d) {
  checkUnlockedDesktop(d)
  checkIdle(d)
}

export function checkInteractiveDoctor(d) {
  assert.equal(d.machine, 'DSH-CUA-WIN11')
  assert.ok(d.feature === 'doctor' && d.ready === true && !d.error)
  assert.ok(d.session.vm.includes('VMware') && Number.isInteger(d.session.sid) && d.session.sid > 0 && d.session.shell === true)
  assert.deepEqual(d.session.busy, [])
  checkUnlockedDesktop(d.desktop)
}

export function checkDoctor(d) {
  checkInteractiveDoctor(d)
  checkIdle(d.desktop)
}

// A proxy and the shared server can coexist. Never deduplicate by image path.
export function checkInteractiveProvider(p, expectedPath, expectedPatch, expectedVersion) {
  assert.equal(p.dsh, expectedVersion)
  assert.equal(p.patch, expectedPatch)
  assert.equal(p.platform, 'windows')
  assert.equal(p.sessionLocked, false)
  assert.equal(p.systemInput, false)
  checkUnlockedDesktop(p.desktop)
  for (const op of ['getState', 'invoke', 'screenshot', 'setValue']) assert.ok(p.methods.includes(op), op)
  assert.ok(expectedPath && p.helpers.every(h => h.path === expectedPath && typeof h.server === 'boolean' &&
    Number.isSafeInteger(h.pid) && h.pid > 0 && /^[1-9][0-9]*$/.test(h.start)), 'unexpected or unidentifiable helper')
  const servers = p.helpers.filter(h => h.server)
  assert.equal(servers.length, 1, 'expected one shared server')
  return servers[0]
}

export function checkProvider(p, expectedPath, expectedPatch = null, expectedVersion = version) {
  const server = checkInteractiveProvider(p, expectedPath, expectedPatch, expectedVersion)
  checkIdle(p.desktop)
  return server
}

export function checkNative(p, id) {
  assert.match(p.title, /^dsh-cua forms-dpi [a-f0-9]{6}$/)
  const root = p.before.split('\n')[0]
  assert.ok(root.includes(p.title) && root === p.after.split('\n')[0])
  assert.ok(!p.before.includes(id))
  for (const [tree, text] of [[p.before, ''], [p.after, id]]) {
    const inputs = tree.split('\n').filter(line => line.includes('automationId="text1"'))
    assert.equal(inputs.length, 1)
    assert.ok(inputs[0].includes(` = "${text}"`))
    assert.ok(tree.includes('automationId="button1"'))
  }
  assert.deepEqual(p.events.map(e => [e.field, e.via, e.value]), [
    ['ready', 'Shown', 'forms-dpi'], ['text1', 'TextChanged', id], ['button1', 'Click', '1'],
  ])
}
