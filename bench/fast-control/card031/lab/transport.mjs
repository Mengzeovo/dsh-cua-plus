import assert from 'node:assert/strict'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { isAbsolute, join, relative, resolve, win32 } from 'node:path'
import { pathToFileURL } from 'node:url'

export const DEFAULT_LAB_DIR = 'E:\\VMMachine\\dsh-cua-win11'
export const SHARE_ROOT = '\\\\vmware-host\\Shared Folders\\plus'
export const VMRUN = 'E:\\VMware\\vmrun.exe'
const PS5 = 'powershell.exe'

function normWinPath(p) { return resolve(String(p)).replaceAll('/', '\\').replace(/\\+$/, '').toLowerCase() }

// Pure check on .vmx text: the 'plus' share must map hostPath===mainRepo and be strictly read-only.
export function assertReadOnlyPlusMapping(vmxText, mainRepo) {
  const lines = String(vmxText).split(/\r?\n/).map(l => l.trim())
  const slots = []
  for (const line of lines) {
    const m = line.match(/^(sharedFolder\d+)\.guestName\s*=\s*"([^"]+)"$/i)
    if (m && m[2].toLowerCase() === 'plus') slots.push(m[1])
  }
  assert.ok(slots.length > 0, 'VMX has no sharedFolder guestName=plus')
  const kv = new Map(lines.map(l => { const i = l.indexOf(' = '); return i > 0 ? [l.slice(0, i), l.slice(i + 3)] : [l, ''] }))
  const expectedMain = normWinPath(mainRepo)
  for (const slot of slots) {
    const get = k => kv.get(slot + '.' + k)
    assert.equal(get('enabled'), '"TRUE"', slot + ' must be enabled=TRUE')
    assert.equal(get('present'), '"TRUE"', slot + ' must be present=TRUE')
    assert.equal(get('readAccess'), '"TRUE"', slot + ' must be readAccess=TRUE')
    assert.equal(get('writeAccess'), '"FALSE"', slot + ' must be writeAccess=FALSE (read-only)')
    const hp = (get('hostPath') || '').replace(/^"|"$/g, '')
    assert.ok(hp && normWinPath(hp) === expectedMain, slot + ' hostPath must equal main checkout: ' + hp)
  }
  return slots
}

// Map a host directory under mainRepo to its UNC path through the read-only 'plus' share.
export function mapToReadOnlyShare(mainRepo, hostDir, shareRoot = SHARE_ROOT) {
  const rel = relative(resolve(mainRepo), resolve(hostDir))
  assert.ok(rel && !rel.startsWith('..') && !isAbsolute(rel), 'bundle/work dir must be inside main checkout for read-only share: ' + hostDir)
  assert.ok(!/\r|\n/.test(rel), 'unsafe path')
  return win32.join(shareRoot, ...rel.split(/[\\/]/))
}

export function defaultSpawnSync(cmd, args, opts = {}) {
  return spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024, ...opts })
}

export function parseGuestOutput(text) {
  const s = String(text ?? '')
  const chunks = [...s.matchAll(/^CUA:([A-Za-z0-9+/=]+)\s*$/gm)].map(m => m[1])
  assert.ok(chunks.length > 0, 'missing CUA evidence chunks')
  const evidence = JSON.parse(Buffer.from(chunks.join(''), 'base64').toString('utf8'))
  const endMatches = [...s.matchAll(/^END:(.+)$/gm)]
  assert.ok(endMatches.length === 1, 'expected exactly one END cleanup receipt, got ' + endMatches.length)
  const cleanup = JSON.parse(endMatches[0][1])
  const runnerErrors = [...s.matchAll(/^RUNNER-ERROR:(.+)$/gm)].map(m => m[1].trim())
  return { evidence, cleanup, runnerErrors }
}

export function createVmTransport({ labDir = DEFAULT_LAB_DIR, vmxPath = join(labDir, 'dsh-cua-win11.vmx'), mainRepo, shareRoot = SHARE_ROOT, vmrun = VMRUN, spawnSyncImpl = defaultSpawnSync }) {
  assert.ok(mainRepo, 'mainRepo required')
  const mainReal = realpathSync(mainRepo)
  const runCmd = (cmd, args, opts = {}) => {
    const r = spawnSyncImpl(cmd, args, { timeout: 600000, ...opts })
    if (r.error) throw r.error
    return r
  }
  const runGuestCode = code => {
    const r = runCmd('pwsh.exe', ['-NoProfile', '-File', join(labDir, 'vm.ps1'), '-Interactive', '-Code', code], { timeout: 600000 })
    return { code: r.status, stdout: r.stdout || '', stderr: r.stderr || '' }
  }

  return {
    // Read-only VM checks only. Never called until local preflightLocal() has passed.
    preflightVm() {
      const vmxText = readFileSync(vmxPath, 'utf8')
      const slots = assertReadOnlyPlusMapping(vmxText, mainReal)
      const list = runCmd(vmrun, ['list'])
      assert.equal(list.status, 0, 'vmrun list failed')
      assert.ok(list.stdout.split(/\r?\n/).some(l => normWinPath(l) === normWinPath(vmxPath)), 'target VMX not running: ' + vmxPath)
      const probe = runGuestCode('$env:COMPUTERNAME + "|" + $env:LOCALAPPDATA + "|" + (Get-Process -Id $PID).SessionId')
      assert.equal(probe.code, 0, 'guest preflight vm.ps1 failed: ' + probe.stderr.slice(-400))
      const line = probe.stdout.split(/\r?\n/).map(s => s.trim()).find(l => l.startsWith('DSH-CUA-WIN11|'))
      assert.ok(line, 'guest preflight missing DSH-CUA-WIN11 identity')
      const [, localAppData, sid] = line.split('|')
      assert.ok(localAppData && /^[a-zA-Z]:\\/.test(localAppData), 'guest LOCALAPPDATA invalid')
      return { vmx: vmxPath, shareSlots: slots, readOnlyShare: true, machine: 'DSH-CUA-WIN11', localAppData, sid: Number(sid) }
    },
    runGuestTask({ taskIndex, shareBundleDir, guestBaseDir, stockOnce = false }) {
      assert.equal(typeof stockOnce, 'boolean')
      assert.ok(Number.isInteger(taskIndex) && taskIndex >= 1 && taskIndex <= (stockOnce ? 1 : 4))
      assert.ok(!/\r|\n|'/.test(shareBundleDir) && !/\r|\n|'/.test(guestBaseDir))
      const scriptPath = win32.join(shareBundleDir, 'guest-runner.ps1')
      const code = [
        `$ErrorActionPreference='Stop'`,
        `& ${PS5} -NoProfile -ExecutionPolicy Bypass -File '${scriptPath}' -BundleShare '${shareBundleDir}' -GuestBaseDir '${guestBaseDir}' -TaskIndex ${taskIndex}${stockOnce ? ' -StockOnce' : ''}`,
        `$scriptExit=$LASTEXITCODE`,
        `'RUNNER-PROC-EXIT:' + $scriptExit`,
      ].join('\n')
      const out = runGuestCode(code)
      const parsed = parseGuestOutput(out.stdout)
      if (!/^RUNNER-PROC-EXIT:0\s*$/m.test(out.stdout)) parsed.runnerErrors.push('RUNNER_EXIT_MISSING_OR_FAILED')
      return { ...parsed, outerCode: out.code, stderrTail: out.stderr.slice(-2000), stdoutTail: out.stdout.slice(-4000) }
    },
  }
}
