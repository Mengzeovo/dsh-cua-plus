import assert from 'node:assert/strict'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, lstatSync, rmdirSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir, hostname } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { parseGuestOutput } from './transport.mjs'

const REV = 'd'.repeat(40)
const sha = p => createHash('sha256').update(readFileSync(p)).digest('hex')

function resolveNodeExe() {
  const r = spawnSync('node', ['-p', 'process.execPath'], { encoding: 'utf8' })
  assert.equal(r.status, 0)
  return r.stdout.trim()
}

const FAKE_DOCTOR = [
  "import { writeFileSync } from 'node:fs'",
  "const d = { machine: process.env.COMPUTERNAME, feature: 'doctor', ready: true, desktop: { sessionFlags: 1, locked: false, logonUI: false, idleMs: 3000 }, session: { vm: 'VMware', sid: 1, shell: true, busy: [] } }",
  "writeFileSync(process.argv[2], JSON.stringify(d))",
  "console.log('DOCTOR_OK')",
].join('\n')

const FAKE_GUEST = [
  "import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'",
  "import { dirname, join, relative } from 'node:path'",
  "const idx = process.argv.indexOf('--input')",
  "const raw = readFileSync(process.argv[idx + 1], 'utf8')",
  "if (raw.charCodeAt(0) === 0xFEFF) throw new Error('BOM found in lab-input.json')",
  "const input = JSON.parse(raw)",
  "if (input.signalTimeoutMs !== 45000 || 'launch' in input) throw new Error('bad input contract')",
  "if (!input.expectedFiles || !input.expectedFiles.archive || !input.doctor) throw new Error('missing fields')",
  "if (existsSync(join(input.root, 'events.jsonl'))) throw new Error('stale events')",
  "mkdirSync(input.root + '/home')",
  "writeFileSync(join(input.root, 'home/state.txt'), 'fresh')",
  "const mode = process.env.FAKE_GUEST_MODE || 'ok'",
  "if (['linked', 'unexpected', 'pnpm', 'missing-profile', 'unlisted'].includes(mode)) {",
  "  const profile = join(input.root, 'home/profiles/cua-mcp')",
  "  const projects = join(input.root, 'home/store/v11/projects')",
  "  if (mode !== 'missing-profile') mkdirSync(join(profile, 'node_modules'), { recursive: true })",
  "  mkdirSync(projects, { recursive: true })",
  "  function link(target, path) {",
  "    if (mode === 'pnpm') {",
  "      try { return symlinkSync(relative(dirname(path), target), path, 'dir') }",
  "      catch (error) { if (error.code !== 'EPERM') throw error }",
  "    }",
  "    symlinkSync(target, path, 'junction')",
  "  }",
  "  if (mode !== 'missing-profile') link(join(input.root, 'plus'), join(profile, 'node_modules/dsh-cua-plus'))",
  "  link(['unexpected', 'missing-profile'].includes(mode) ? join(input.root, 'plus') : profile, join(projects, 'a'.repeat(32)))",
  "  if (mode === 'unlisted') link(profile, join(input.root, 'home/unlisted'))",
  "}",
  "const ok = mode !== 'fail'",
  "writeFileSync(join(input.root, 'events.jsonl'), JSON.stringify({ ev: 'ready' }) + String.fromCharCode(10) + JSON.stringify({ ev: 'done' }) + String.fromCharCode(10))",
  "writeFileSync(join(input.root, 'lab-receipt.json'), JSON.stringify({ ok, outerTimedOut: false, report: { verified: ok, elapsedMs: 77 } }))",
  "writeFileSync(join(input.root, 'host-result.json'), JSON.stringify({ ok, report: { verified: ok }, error: ok ? null : 'simulated' }))",
  "process.exit(ok ? 0 : 1)",
].join('\n')

function execTar(args) {
  const r = spawnSync('tar.exe', args, { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
}

function makeLocalBundle() {
  const base = mkdtempSync(join(tmpdir(), 'c031-gr-'))
  const share = join(base, 'share')
  const guestBase = join(base, 'guest-lab')
  mkdirSync(join(share, 'src/lab-test'), { recursive: true })
  writeFileSync(join(share, 'src/lab-test/fake-guest.mjs'), FAKE_GUEST)
  writeFileSync(join(share, 'src/lab-test/fake-doctor.mjs'), FAKE_DOCTOR)
  execTar(['-cf', join(share, 'source.tar'), '-C', join(share, 'src'), '.'])
  const archiveSha = sha(join(share, 'source.tar'))
  writeFileSync(join(share, 'manifest.json'), JSON.stringify({ revision: REV, base: REV, archive: archiveSha }))
  writeFileSync(join(share, 'Card031.exe'), 'MZ-card031')
  mkdirSync(join(share, 'plus/dev'), { recursive: true })
  writeFileSync(join(share, 'plus/dev/cua-mcp.patch.yml'), 'patch')
  writeFileSync(join(share, 'bundle-manifest.json'), JSON.stringify({ revision: REV, sourceArchive: archiveSha, targetSha256: sha(join(share, 'Card031.exe')), plusFiles: { 'dev/cua-mcp.patch.yml': sha(join(share, 'plus/dev/cua-mcp.patch.yml')) }, appAsarSha256: 'x', electronExeSha256: 'y' }))
  mkdirSync(join(share, 'runtime/resources'), { recursive: true })
  writeFileSync(join(share, 'runtime/resources/app.asar'), 'fake-asar-payload')
  writeFileSync(join(share, 'runtime-manifest.json'), JSON.stringify({ 'resources/app.asar': sha(join(share, 'runtime/resources/app.asar')) }))
  const tasks = [
    { index: 0, taskId: 'c031-bt1-1', scenario: 'clear', side: 'S' },
    { index: 1, taskId: 'c031-bt1-2', scenario: 'clear', side: 'P' },
    { index: 2, taskId: 'c031-bt1-3', scenario: 'delayed', side: 'P' },
    { index: 3, taskId: 'c031-bt1-4', scenario: 'delayed', side: 'S' },
  ]
  writeFileSync(join(share, 'plan.json'), JSON.stringify({ batchId: 'bt1', revision: REV, tasks }))
  return { base, share, guestBase, tasks, cleanup: () => rmSync(base, { recursive: true, force: true }) }
}

const taskRoot = (bundle, taskIndex) => join(bundle.guestBase, 'card031-' + bundle.tasks[taskIndex - 1].taskId)
const statePath = (bundle, taskIndex) => join(taskRoot(bundle, taskIndex), 'home/state.txt')

// Project only the two directory entries returned to this test process. The underlying
// junctions and the runner's actual non-recursive detach remain real on restricted hosts.
const projectLinkMetadata = `
  $views = $env:CARD031_TEST_LINKS | ConvertFrom-Json
  function Get-ChildItem {
    param([string]$LiteralPath, [switch]$Force)
    foreach ($item in (Microsoft.PowerShell.Management\\Get-ChildItem @PSBoundParameters)) {
      if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
        $view = if ($item.Name -eq 'dsh-cua-plus') { $views.package } else { $views.store }
        if ($view) {
          if ($item.LinkType -ne 'Junction' -or !$item.PSIsContainer) { throw 'Bad link fixture' }
          $attributes = if ($view.file) { [IO.FileAttributes]::ReparsePoint } else { $item.Attributes }
          $item = [pscustomobject]@{ FullName = $item.FullName; Attributes = $attributes; PSIsContainer = !$view.file;
            LinkType = $view.type; Target = $view.target }
        }
      }
      $item
    }
  }
`

function runPs1(bundle, taskIndex, mode, { stockOnce = false, checkSharing = false, views } = {}) {
  const script = resolve('bench/fast-control/card031/lab/guest-runner.ps1')
  const nodeExe = resolveNodeExe()
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k === k.toUpperCase()))
  env.FAKE_GUEST_MODE = mode
  const flags = { BundleShare: bundle.share, GuestBaseDir: bundle.guestBase, TaskIndex: String(taskIndex),
    NodeExe: nodeExe, ExpectedMachine: hostname(), GuestScriptRel: 'lab-test/fake-guest.mjs', DoctorScriptRel: 'lab-test/fake-doctor.mjs' }
  const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script,
    ...Object.entries(flags).flatMap(([key, value]) => ['-' + key, value])]
  if (stockOnce) args.push('-StockOnce')
  assert.ok(args.every(a => typeof a === 'string' && a.length > 0))
  let command = args
  if (checkSharing) {
    env.CARD031_TEST_ARGS = JSON.stringify(args)
    env.CARD031_TEST_SHARE = bundle.share
    command = ['-NoProfile', '-NonInteractive', '-Command', `
      $ErrorActionPreference = 'Stop'
      $rights = [Security.AccessControl.FileSystemRights]::Read -bor [Security.AccessControl.FileSystemRights]::Delete
      $share = [IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete
      $opened = @()
      try {
        foreach ($name in 'plan.json', 'bundle-manifest.json', 'runtime-manifest.json') {
          $path = Join-Path $env:CARD031_TEST_SHARE $name
          $opened += [IO.FileStream]::new($path, [IO.FileMode]::Open, $rights, $share, 4096, [IO.FileOptions]::None)
        }
        $runnerArgs = $env:CARD031_TEST_ARGS | ConvertFrom-Json
        & powershell.exe @runnerArgs
        exit $LASTEXITCODE
      } finally { foreach ($handle in $opened) { $handle.Dispose() } }
    `]
  }
  const deny = mode === 'Get-Item' || mode === 'Get-ChildItem'
  if (mode === 'locked' || deny || views) {
    if (views) env.CARD031_TEST_LINKS = JSON.stringify(views)
    // Shadow only the selected cmdlet in this test process, never change directory permissions.
    const inject = deny ? `
      function ${mode} {
        param([string]$LiteralPath, [switch]$Force)
        if ($LiteralPath -eq (Split-Path -Parent $env:CARD031_TEST_STATE)) {
          # One message collides with the old policy text. Neither may determine the reason.
          if ($env:FAKE_GUEST_MODE -eq 'Get-Item') { throw [UnauthorizedAccessException]::new('Wrong junction target') }
          throw [UnauthorizedAccessException]::new('private-fixture:' + $LiteralPath)
        }
        Microsoft.PowerShell.Management\\${mode} @PSBoundParameters
      }
    ` : views ? projectLinkMetadata : ''
    env.CARD031_TEST_SCRIPT = script
    env.CARD031_TEST_STATE = statePath(bundle, taskIndex)
    env.CARD031_TEST_FLAGS = JSON.stringify(stockOnce ? { ...flags, StockOnce: true } : flags)
    command = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-NonInteractive', '-Command', `
      $ErrorActionPreference = 'Stop'
      $params = @{}
      ($env:CARD031_TEST_FLAGS | ConvertFrom-Json).PSObject.Properties | ForEach-Object { $params[$_.Name] = $_.Value }
      ${inject}
      $handle = $null
      try {
        & $env:CARD031_TEST_SCRIPT @params | ForEach-Object {
          if ($env:FAKE_GUEST_MODE -eq 'locked' -and !$handle -and $_ -like 'CUA:*') {
            $handle = [IO.File]::Open($env:CARD031_TEST_STATE, 'Open', 'Read', 'ReadWrite')
          }
          $_
        }
        exit $LASTEXITCODE
      } finally { if ($handle) { $handle.Dispose() } }
    `]
  }
  const r = spawnSync('powershell.exe', command, { encoding: 'utf8', timeout: 60000, env })
  assert.equal(r.error, undefined)
  try { return { status: r.status, stdout: r.stdout, stderr: r.stderr, ...parseGuestOutput(r.stdout) } }
  catch (e) { throw new Error(e.message + ' status=' + r.status + ' stdout=' + r.stdout + ' stderr=' + r.stderr) }
}

// A delete-access handle with full sharing never deletes anything. Windows checks share
// compatibility in both directions, so a reader denying delete sharing will fail to open.
test('PowerShell 5.1: all three shared JSON readers are compatible with host teardown', () => {
  const b = makeLocalBundle()
  try {
    const r = runPs1(b, 1, 'ok', { checkSharing: true })
    assert.deepEqual(r.runnerErrors, [])
    assert.equal(r.evidence.labReceipt.ok, true)
    assert.equal(r.cleanup.baseCleaned, true)
    assert.equal(r.cleanup.guestExitCode, 0)
  } finally { b.cleanup() }
})

test('PowerShell 5.1: stock-once requires a matching switch and one exact clear S task before deployment', () => {
  const b = makeLocalBundle()
  try {
    const [first] = b.tasks
    const plan = { batchId: 'bt1', revision: REV, mode: 'stock-once', tasks: [first] }
    const save = p => writeFileSync(join(b.share, 'plan.json'), JSON.stringify(p))
    save(plan)
    const result = runPs1(b, 1, 'ok', { stockOnce: true })
    assert.equal(result.evidence.taskId, 'c031-bt1-1')
    assert.equal(result.cleanup.guestExitCode, 0)
    assert.equal(result.cleanup.baseCleaned, true)
    for (const [input, index, single] of [
      [plan, 1, false], [plan, 2, true], [{ ...plan, mode: undefined }, 1, true],
      [{ ...plan, mode: undefined }, 1, false], [{ ...plan, tasks: b.tasks }, 1, true],
      [{ ...plan, tasks: b.tasks }, 1, false], [{ ...plan, tasks: first }, 1, true],
      ...[{ side: 'P' }, { side: 's' }, { scenario: 'delayed' }, { taskId: 'c031-other-1' },
        { index: 1 }, { index: '0' }, { index: null }].map(change => [
          { ...plan, tasks: [{ ...first, ...change }] }, 1, true,
        ]),
    ]) {
      save(input)
      assert.throws(() => runPs1(b, index, 'ok', { stockOnce: single }), /missing CUA evidence chunks status=1 .*PLAN_REJECTED/s)
      assert.equal(existsSync(b.guestBase), false)
    }
  } finally { b.cleanup() }
})

test('guest-runner.ps1 on PowerShell 5.1: success path verifies hashes, uses BOM-free input, cleans root & base dir', () => {
  const b = makeLocalBundle()
  try {
    const r = runPs1(b, 1, 'ok')
    assert.equal(r.runnerErrors.length, 0, JSON.stringify(r.runnerErrors) + ' stderr=' + r.stderr.slice(-500))
    assert.equal(r.evidence.labReceipt.ok, true)
    assert.ok(r.evidence.eventsText.includes('"ready"'))
    assert.equal(r.cleanup.cleaned, true)
    assert.equal(r.cleanup.baseCleaned, true)
    assert.equal(r.cleanup.dailyUntouched, true)
    assert.deepEqual(r.cleanup.remaining, [])
    assert.equal(existsSync(join(b.guestBase, 'card031-c031-bt1-1')), false)
    assert.equal(existsSync(b.guestBase), false)
  } finally { b.cleanup() }
})

test('guest-runner.ps1 on PowerShell 5.1: task failure (exit 1) still emits evidence and cleans guest root', () => {
  const b = makeLocalBundle()
  try {
    const r = runPs1(b, 2, 'fail')
    assert.equal(r.evidence.labReceipt.ok, false)
    assert.equal(r.cleanup.guestExitCode, 1)
    assert.equal(r.cleanup.cleaned, true)
    assert.equal(r.cleanup.dailyUntouched, true)
    assert.equal(existsSync(join(b.guestBase, 'card031-c031-bt1-2')), false)
  } finally { b.cleanup() }
})

test('guest-runner.ps1 on PowerShell 5.1: tampered source.tar rejected before guest script and root cleaned', () => {
  const b = makeLocalBundle()
  try {
    appendFileSync(join(b.share, 'source.tar'), 'tamper')
    const r = runPs1(b, 1, 'ok')
    assert.equal(r.evidence.labReceipt, null)
    assert.ok(r.runnerErrors.some(e => e.includes('source.tar sha mismatch')), JSON.stringify(r.runnerErrors))
    assert.equal(r.cleanup.cleaned, true)
  } finally { b.cleanup() }
})

function assertTeardown(result, bundle, index, failure) {
  assert.equal(result.status, 0)
  assert.equal(result.evidence.labReceipt.ok, true)
  assert.equal(result.cleanup.guestExitCode, 0)
  assert.deepEqual(result.cleanup.remaining, [])
  assert.deepEqual(result.runnerErrors, failure ? ['TASK_CLEANUP_REFUSED'] : [])
  assert.deepEqual(result.cleanup.taskCleanupFailure, failure)
  assert.equal(result.cleanup.cleaned, !failure)
  assert.equal(result.cleanup.baseCleaned, !failure)
  assert.equal(existsSync(bundle.guestBase), !!failure)
  if (failure) assert.equal(readFileSync(statePath(bundle, index), 'utf8'), 'fresh')
}

// pnpm 11.28.5 requests these relative directory links; EPERM selects junctions instead.
const packageView = { type: 'SymbolicLink', target: ['..\\..\\..\\..\\plus'] }
const storeView = { type: 'SymbolicLink', target: ['..\\..\\..\\profiles\\cua-mcp'] }
const relativeViews = { package: packageView, store: storeView }
for (const { name, mode = 'linked', views, reason, operation = 'Get-TaskLinks', index = 2 } of [
  { name: 'junctions' },
  { name: 'native preferred type with EPERM fallback', mode: 'pnpm' },
  { name: 'wrong junction', mode: 'unexpected', reason: 'WRONG_JUNCTION_TARGET' },
  { name: 'both relative directory links', views: relativeViews },
  { name: 'junction plus relative store link', views: { store: storeView } },
  { name: 'stock never installs Plus', views: relativeViews, reason: 'WRONG_LINK_TYPE', index: 1 },
  { name: 'unreadable type', views: { store: { ...storeView, type: null } }, reason: 'LINK_TYPE_UNAVAILABLE' },
  { name: 'unknown type', views: { package: { ...packageView, type: 'UnknownFixture' } }, reason: 'WRONG_LINK_TYPE' },
  { name: 'file symlink', views: { package: { ...packageView, file: true } }, reason: 'WRONG_LINK_TYPE' },
  { name: 'extra target', views: { store: { ...storeView, target: [...storeView.target, 'extra'] } }, reason: 'WRONG_TARGET_COUNT' },
  { name: 'unlisted location', mode: 'unlisted', views: relativeViews, reason: 'UNKNOWN_LINK' },
  { name: 'missing profile', mode: 'missing-profile', views: { store: storeView }, operation: 'Directory.Exists', reason: 'UNVERIFIED_LINK_DESTINATION' },
  { name: 'missing target', views: { package: { ...packageView, target: [] } }, reason: 'WRONG_TARGET_COUNT' },
  { name: 'absolute target', views: { package: { ...packageView, target: ['C:\\private-fixture'] } }, reason: 'WRONG_SYMLINK_TARGET' },
  { name: 'wrong second link', views: { ...relativeViews, store: packageView }, reason: 'WRONG_SYMLINK_TARGET' },
  { name: 'extra traversal', views: { package: { ...packageView, target: ['..\\' + packageView.target[0]] } }, reason: 'WRONG_SYMLINK_TARGET' },
]) {
  test('PowerShell 5.1 validates all pnpm links before guest teardown: ' + name, () => {
    const b = makeLocalBundle()
    const root = taskRoot(b, index)
    const paths = [join(root, 'home/profiles/cua-mcp/node_modules/dsh-cua-plus'), join(root, 'home/store/v11/projects', 'a'.repeat(32))]
    if (mode === 'missing-profile') paths.shift()
    if (mode === 'unlisted') paths.push(join(root, 'home/unlisted'))
    try {
      const r = runPs1(b, index, mode, { views })
      assertTeardown(r, b, index, reason ? { stage: 'validate-links', operation, reason } : undefined)
      if (reason) {
        assert.doesNotMatch(r.stdout + r.stderr, /private-fixture|UnknownFixture/)
        for (const p of paths) assert.ok(lstatSync(p).isSymbolicLink())
        assert.equal(readFileSync(join(root, 'plus/dev/cua-mcp.patch.yml'), 'utf8'), 'patch')
      }
    } finally {
      for (const p of paths) if (lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink()) rmdirSync(p)
      b.cleanup()
    }
  })
}

test('PowerShell 5.1 reports a sharing violation separately from link validation without exposing paths', () => {
  const b = makeLocalBundle()
  try {
    const r = runPs1(b, 2, 'locked')
    assertTeardown(r, b, 2, { stage: 'remove-tree', operation: 'Remove-Item', reason: 'SHARING_VIOLATION' })
  } finally { b.cleanup() }
})

for (const operation of ['Get-Item', 'Get-ChildItem']) {
  test('PowerShell 5.1 identifies a denied nested validation call without leaking its message: ' + operation, () => {
    const b = makeLocalBundle()
    try {
      const r = runPs1(b, 2, operation)
      assertTeardown(r, b, 2, { stage: 'validate-links', operation, reason: 'ACCESS_DENIED' })
      assert.doesNotMatch(r.stdout + r.stderr, /private-fixture:|Wrong junction target/)
    } finally { b.cleanup() }
  })
}
