import assert from 'node:assert/strict'
import test from 'node:test'
import * as fsmod from 'node:fs'
import * as osmod from 'node:os'
import * as pathmod from 'node:path'
import { assertReadOnlyPlusMapping, mapToReadOnlyShare, parseGuestOutput, createVmTransport } from './transport.mjs'

const MAIN = 'D:\\0-CodeVault\\dsh-cua-plus'
function vmx(writeAccess = 'FALSE', hostPath = MAIN) {
  return [
    'sharedFolder0.enabled = "TRUE"',
    'sharedFolder0.present = "TRUE"',
    'sharedFolder0.readAccess = "TRUE"',
    'sharedFolder0.writeAccess = "' + writeAccess + '"',
    'sharedFolder0.hostPath = "' + hostPath + '"',
    'sharedFolder0.guestName = "plus"',
  ].join('\r\n')
}

test('assertReadOnlyPlusMapping enforces read-only mapping of main checkout', () => {
  assert.deepEqual(assertReadOnlyPlusMapping(vmx(), MAIN), ['sharedFolder0'])
  assert.throws(() => assertReadOnlyPlusMapping(vmx('TRUE'), MAIN), /writeAccess=FALSE/)
  assert.throws(() => assertReadOnlyPlusMapping(vmx('FALSE', 'D:\\other\\checkout'), MAIN), /hostPath/)
  assert.throws(() => assertReadOnlyPlusMapping('sharedFolder0.guestName = "other"', MAIN), /no sharedFolder/)
})

test('mapToReadOnlyShare only maps children inside main checkout', () => {
  const p = mapToReadOnlyShare(MAIN, MAIN + '\\bench\\tmp\\b1')
  assert.ok(p.startsWith('\\\\vmware-host\\Shared Folders\\plus\\bench\\tmp\\b1'), p)
  assert.throws(() => mapToReadOnlyShare(MAIN, 'D:\\outside\\bundle'), /inside main checkout/)
})

test('parseGuestOutput decodes chunked CUA base64 and single END line', () => {
  const payload = { taskId: 't1', labReceipt: { ok: true, note: '中文证据' }, n: 1 }
  const b64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64')
  const text = 'noise\nCUA:' + b64.slice(0, 20) + '\nCUA:' + b64.slice(20) + '\nEND:{"taskId":"t1","cleaned":true,"remaining":[]}\n'
  const r = parseGuestOutput(text)
  assert.equal(r.evidence.labReceipt.note, '中文证据')
  assert.equal(r.cleanup.cleaned, true)
  assert.throws(() => parseGuestOutput('CUA:' + b64), /END/)
  assert.throws(() => parseGuestOutput('CUA:' + b64 + '\nEND:{}\nEND:{}'), /exactly one END/)
})

test('createVmTransport preflightVm is read-only and runGuestTask uses interactive vm.ps1', () => {
  const fs = fsmod, os = osmod, path = pathmod
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c031-vm-'))
  try {
    const vmxPath = path.join(dir, 'dsh-cua-win11.vmx')
    fs.writeFileSync(vmxPath, vmx('FALSE', dir))
    const calls = []
    const spawnSyncImpl = (cmd, args) => {
      calls.push({ cmd, args })
      if (cmd === 'pwsh.exe') {
        const code = args.at(-1)
        if (code.includes('COMPUTERNAME')) return { status: 0, stdout: 'DSH-CUA-WIN11|C:\\Users\\lab\\AppData\\Local|3\n', stderr: '' }
        return { status: 0, stdout: 'CUA:' + Buffer.from('{"taskId":"x"}').toString('base64') + '\nEND:{"taskId":"x","cleaned":true,"remaining":[]}\n', stderr: '' }
      }
      return { status: 0, stdout: vmxPath + '\n', stderr: '' }
    }
    const tr = createVmTransport({ labDir: dir, vmxPath, mainRepo: dir, spawnSyncImpl })
    const pre = tr.preflightVm()
    assert.equal(pre.readOnlyShare, true)
    assert.equal(pre.localAppData, 'C:\\Users\\lab\\AppData\\Local')
    const preCode = calls.find(c => c.cmd === 'pwsh.exe').args.at(-1)
    assert.ok(!/New-Item|Remove-Item|Set-Content|Copy-Item/.test(preCode), 'preflight code must be read-only')
    const res = tr.runGuestTask({ taskIndex: 1, shareBundleDir: '\\\\vmware-host\\Shared Folders\\plus\\b', guestBaseDir: 'C:\\Users\\lab\\AppData\\Local\\card031-lab-b' })
    assert.equal(res.cleanup.cleaned, true)
    const runCall = calls.at(-1)
    assert.ok(runCall.args.includes('-Interactive') && runCall.args.at(-2) === '-Code')
    assert.doesNotMatch(runCall.args.at(-1), /-StockOnce/)
    const single = { stockOnce: true, shareBundleDir: 'C:/Share', guestBaseDir: 'C:/Lab' }
    const before = calls.length
    assert.throws(() => tr.runGuestTask({ ...single, taskIndex: 2 }))
    assert.equal(calls.length, before)
    tr.runGuestTask({ ...single, taskIndex: 1 })
    assert.match(calls.at(-1).args.at(-1), /-TaskIndex 1 -StockOnce\n/)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})
