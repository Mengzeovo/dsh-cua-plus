#!/usr/bin/env node
// v0.3.0 03 工单宿主机授权实验入口。默认（无参数或 plan）只输出计划，不触碰 VM、桌面、网络或配置。
// execute 仅供负责人另行授权后手工运行：固定未修改基线、独占 Win11 来宾、空白 home、只读共享、禁止系统输入。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { appendFileSync, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { payload, measureTools } from '../../rc4/host/plus.mjs'
import { runtime, run } from '../../rc4/host/runtime.mjs'
import { checkDoctor, winBin } from '../../rc4/host/guard.mjs'
import { instrumentTraceExport } from './probe-trace.mjs'
import { buildScenarioPlan } from './guest-helpers.mjs'

const here = dirname(fileURLToPath(import.meta.url))
export const defaultRepoRoot = resolve(here, '../../..')
export const ALLOWED_BASELINES = Object.freeze({
  v022: 'e417c971cffff76ce776121b6bb4977cb0375591',
  'integration-base': 'c93a15f08c362cfd62e3a61d6ede3fa20c3a60f8',
})
const helper = winBin + '/dsh-cua-windows.exe'
const MODES = ['unattended', 'dual-agent', 'human']
const VALUE_FLAGS = new Set(['--mode', '--rounds', '--baseline', '--evidence-dir', '--build-kind', '--ack-human-protocol', '--human-participant'])
const BOOL_FLAGS = new Set(['--ack-exclusive-lab', '--ack-probe-trace', '--ack-no-simulated-input'])

function parseFlags(args) {
  const out = {}
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (BOOL_FLAGS.has(a)) { out[a] = true; continue }
    if (VALUE_FLAGS.has(a)) {
      if (i + 1 >= args.length) throw new Error('参数缺值: ' + a)
      out[a] = args[++i]
      continue
    }
    throw new Error('未知参数: ' + a)
  }
  return out
}

function parseRounds(v) {
  const n = v === undefined ? 3 : Number(v)
  if (!Number.isInteger(n) || n < 1 || n > 30) throw new Error('--rounds 必须是 1..30 的整数（建议最小样本口径）')
  return n
}

export function parseLabRequest(argv, { repoRoot = defaultRepoRoot, env = process.env } = {}) {
  const args = [...argv]
  const sub = args[0] && !args[0].startsWith('--') ? args.shift() : 'plan'
  if (!['plan', 'execute'].includes(sub)) throw new Error('未知子命令: ' + sub + '（仅允许 plan 或 execute）')
  const f = parseFlags(args)
  const mode = f['--mode'] ?? 'unattended'
  if (!MODES.includes(mode)) throw new Error('--mode 仅允许 ' + MODES.join(' / '))
  const rounds = parseRounds(f['--rounds'])
  if (sub === 'plan') {
    return {
      command: 'plan', willTouchVm: false, willTouchDesktop: false, willUseNetwork: false,
      mode, rounds, baseline: f['--baseline'] ?? 'v022',
      baselines: ALLOWED_BASELINES,
      plannedItems: buildScenarioPlan({ mode, humanLicense: false }),
      ...(mode === 'human' ? { plannedItemsIfHumanLicensed: buildScenarioPlan({ mode, humanLicense: true }) } : {}),
      notes: [
        '本 plan 仅预览计划，不触碰 VM/桌面/网络，不读写用户配置。',
        '受控窗口公开接口接缝不能证明模型收到 cua-activity 提醒；模型在途介入与宿主应用撤权留给 05/09 宿主层。',
        'execute 需要独占确认、检出目录之外的绝对 --evidence-dir；human 另需人机方案编号、参与者标记和禁模拟输入确认。',
      ],
    }
  }
  if (env.DSH_CUA_ALLOW_INPUT) throw new Error('禁止在设置 DSH_CUA_ALLOW_INPUT 的环境下运行：本实验不启用系统输入')
  if (!f['--ack-exclusive-lab']) throw new Error('缺少 --ack-exclusive-lab：须确认独占 DSH-CUA-WIN11 且已告知窗口占用范围')
  const ev = f['--evidence-dir']
  if (!ev || !isAbsolute(ev)) throw new Error('必须提供绝对路径 --evidence-dir（位于检出目录之外）')
  const evidenceDir = resolve(ev), root = resolve(repoRoot)
  const rel = relative(root, evidenceDir)
  if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))) throw new Error('evidence-dir 不得位于检出目录内：' + evidenceDir)
  const baselineName = f['--baseline'] ?? 'v022'
  const baselineCommit = ALLOWED_BASELINES[baselineName]
  if (!baselineCommit) throw new Error('不支持的 --baseline：' + baselineName + '（仅允许固定未修改提交 ' + Object.keys(ALLOWED_BASELINES).join(', ') + '）')
  const buildKind = f['--build-kind'] ?? 'baseline-unmodified'
  if (buildKind !== 'baseline-unmodified' && buildKind !== 'baseline-probe-trace') throw new Error('不支持的 --build-kind: ' + buildKind)
  if (buildKind === 'baseline-probe-trace' && !f['--ack-probe-trace']) throw new Error('插桩轨迹轮须显式加 --ack-probe-trace，且不得冒充未修改旧版')
  let humanAuthorization = null
  if (mode === 'human') {
    const protocolId = f['--ack-human-protocol']
    if (!protocolId || !/^[A-Za-z0-9_.-]{3,64}$/.test(protocolId)) throw new Error('human 模式必须提供人机试验方案编号 --ack-human-protocol <ID>')
    const participant = f['--human-participant']
    if (!participant || String(participant).length < 2) throw new Error('human 模式必须标记参与者代号 --human-participant')
    if (!f['--ack-no-simulated-input']) throw new Error('human 模式必须加 --ack-no-simulated-input 确认全程无脚本模拟用户输入')
    humanAuthorization = { protocolId, participantLabel: String(participant), noSimulatedInputConfirmed: true }
  }
  return {
    command: 'execute', gatesPassed: true, mode, rounds,
    baseline: baselineName, baselineCommit, buildKind, evidenceDir,
    humanAuthorization, repoRoot: root,
  }
}

// 与 bench/rc4/host/verify.mjs 相同的已核验 rc.4 运行时白名单清单（纯函数，只列路径）。
export function runtimeFiles(root) {
  const native = readdirSync(join(root, winBin)).filter(f => f.endsWith('.dll')).map(f => winBin + '/' + f)
  const modules = 'resources/app.asar.unpacked/dsh/node_modules'
  return ['DeepSeek Harness.exe', 'icudtl.dat', 'ffmpeg.dll', 'snapshot_blob.bin', 'v8_context_snapshot.bin',
    'resources/app.asar', helper, helper + '.config', ...native,
    ...['@deepseek-ai/dsh-session-log-export/node_modules/fflate',
      '@deepseek-ai/libreoffice-kit', '@deepseek-ai/libreoffice-kit-win32-x64', '@swc/helpers', 'base64-js',
      'brotli', 'clone', 'dfa', 'fast-deep-equal', 'fflate', 'fontkit', 'pako', 'restructure', 'saxes', 'tiny-inflate',
      'unicode-properties', 'unicode-trie', 'xmlchars'].map(name => modules + '/' + name + '/package.json'),
    ...['node-addon-require-builtin-win32-x64-msvc/prebuilt/win32-x64-msvc-napi-v9.node',
      'fast-deep-equal/index.js', 'fast-deep-equal/es6/index.js',
      'koffi/package.json', 'koffi/index.js', 'koffi/index.cjs', 'koffi/src/koffi/src/static.js', 'koffi/src/koffi/src/static.cjs',
      'koffi/src/koffi/index.js', 'koffi/src/koffi/index.cjs', 'koffi/src/koffi/indirect.cjs', 'koffi/src/koffi/indirect.js',
      '@koromix/koffi-win32-x64/index.js', '@koromix/koffi-win32-x64/package.json',
      '@koromix/koffi-win32-x64/win32_x64/koffi.node'].map(f => modules + '/' + f),
    ...readdirSync(join(root, modules, '@img/sharp-win32-x64/lib')).filter(f => /\.(node|dll)$/.test(f)).map(f => modules + '/@img/sharp-win32-x64/lib/' + f)]
}

const sha = p => createHash('sha256').update(readFileSync(p)).digest('hex')

function buildBaselinePlus({ repo, commit, dir, log, instrument }) {
  const meta = ['package.json', 'cordis.patch.yml', 'dev/cua-mcp.patch.yml', 'icon.svg', 'locale/en.json', 'locale/zh.json']
  const prov = 'upstream/computer-use/cua-windows'
  const inputs = [...meta, 'package-lock.json', 'scripts/build.mjs', ...['src', 'native/Directory.Build.props', 'native/protocol.schema.json', 'native/entry', 'native/protocol'].map(n => prov + '/' + n)]
  const tar = join(dir, 'src.tar'), cwd = join(dir, 'src')
  mkdirSync(cwd, { recursive: true })
  run('git', ['archive', '--format=tar', '--output=' + tar, commit, '--', ...inputs], { cwd: repo })
  run('tar.exe', ['-xf', tar, '-C', cwd])
  let probeInfo = null
  if (instrument) {
    const tmpAdapter = join(dir, 'Boundary03.cs')
    copyFileSync(join(repo, 'bench/fast-control/interference/Boundary03.cs'), tmpAdapter)
    instrumentTraceExport(cwd, tmpAdapter)
    probeInfo = {
      inputSha256: sha(join(cwd, 'upstream/computer-use/cua-windows/native/entry/Input.cs')),
      boundarySha256: sha(join(cwd, 'upstream/computer-use/cua-windows/native/entry/Boundary03.cs')),
    }
  }
  const env = { ...process.env, RestoreLockedMode: 'true', DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1',
    RestoreSources: process.env.NUGET_PACKAGES || join(process.env.USERPROFILE, '.nuget/packages'),
    npm_config_logs_max: '0', npm_config_update_notifier: 'false' }
  const build = (exe, args) => {
    const r = spawnSync(exe, args, { cwd, env, encoding: 'utf8', windowsHide: true, timeout: 180000 })
    appendFileSync(log, [exe + ' ' + args.join(' '), r.stdout, r.stderr, 'exit=' + r.status, ''].join('\n').replace(/(Users[\\/]+)[^\/\n]+/gi, '$1<REDACTED>'))
    if (r.status !== 0) throw new Error('基线隔离构建失败，见 build.log: ' + (r.stderr || '').slice(0, 500))
  }
  build('cmd.exe', ['/d', '/c', 'npm', 'ci', '--offline', '--legacy-peer-deps', '--ignore-scripts', '--no-audit', '--no-fund'])
  build(process.execPath, ['scripts/build.mjs'])
  const stage = join(dir, 'stage/plus')
  const files = {}
  for (const n of payload) {
    const from = join(cwd, n), to = join(stage, n)
    mkdirSync(dirname(to), { recursive: true })
    copyFileSync(from, to)
    files[n] = sha(to)
  }
  return { files, exe: files['native/bin/win-x64/dsh-cua-windows.exe'], js: files['lib/windows.js'], patch: files['dev/cua-mcp.patch.yml'], backendRevision: commit, probe: probeInfo }
}

export async function executeLab(req) {
  assert.equal(req.gatesPassed, true, '必须先通过 parseLabRequest 授权门')
  assert.equal(process.platform, 'win32')
  const repo = req.repoRoot
  const git = (...a) => run('git', a, { cwd: repo })
  assert.equal(git('status', '--porcelain'), '', 'execute 要求干净已提交检出')
  const driverRevision = git('rev-parse', 'HEAD')
  const main = dirname(resolve(git('rev-parse', '--git-common-dir')))
  assert.notEqual(repo, main)
  const lab = 'E:/VMMachine/dsh-cua-win11'
  const vmx = join(lab, 'dsh-cua-win11.vmx')
  const vmps = join(lab, 'vm.ps1')
  const share = '\\\\vmware-host\\Shared Folders\\plus'
  assert.ok(existsSync(vmps) && existsSync(vmx), '实验室 vm.ps1 / vmx 不存在')
  const mapped = readFileSync(vmx, 'utf8').split(/\r?\n/)
  const slots = mapped.filter(l => /^sharedFolder\d+\.guestName = "plus"$/i.test(l))
  assert.ok(slots.length, '缺少 plus 只读共享')
  for (const entry of slots) {
    const p = entry.split('.')[0]
    for (const [k, v] of Object.entries({ enabled: 'TRUE', present: 'TRUE', readAccess: 'TRUE', writeAccess: 'FALSE', hostPath: main })) {
      assert.ok(mapped.includes(p + '.' + k + ' = "' + v + '"'), 'plus 共享映射不符: ' + k)
    }
  }
  assert.ok(run('E:/VMware/vmrun.exe', ['list']).split(/\r?\n/).includes(vmx), '专用 VM 未开机')
  mkdirSync(req.evidenceDir, { recursive: true })
  const id = 'd3-' + randomUUID().slice(0, 13)
  const workTmp = join(main, 'bench/tmp', id)
  const temp = join(workTmp, 'transfer')
  const archive = join(temp, 'bundle.tar')
  const buildLog = join(req.evidenceDir, 'build.log')
  mkdirSync(temp, { recursive: true })
  const report = { id, started: new Date().toISOString(), ok: false, revision: driverRevision, baseline: req.baselineCommit, buildKind: req.buildKind, evidenceDir: req.evidenceDir }
  const json = v => JSON.stringify(v, null, 2) + '\n'
  console.log('Evidence:', req.evidenceDir)
  try {
    const root = dirname(process.env.DSH_NODE_EXECUTABLE || join('E:/DeepseekHarness', 'DeepSeek Harness.exe'))
    const runtimeStamp = runtime(root)
    const linkToolsHash = measureTools(root)
    assert.equal(sha(join(root, helper + '.config')), '0ccac3815cd0cf1e22e4ddd6fb634c6866d7aa7a02a136e1f0b035b4fb0740ff')
    const build = buildBaselinePlus({ repo, commit: req.baselineCommit, dir: join(workTmp, 'build'), log: buildLog, instrument: req.buildKind === 'baseline-probe-trace' })
    report.build = build
    const manifest = { id, buildKind: req.buildKind, build, linkTools: linkToolsHash, runtime: runtimeStamp, driverRevision, revision: req.baselineCommit, mode: req.mode, rounds: req.rounds, humanAuthorization: req.humanAuthorization }
    writeFileSync(join(temp, 'measurement.json'), json(manifest))
    const rfiles = runtimeFiles(root)
    for (const f of rfiles) assert.ok(lstatSync(join(root, f)).isFile(), '运行时文件缺失 ' + f)
    const sources = [
      ...['paths.mjs', 'dsh-mcp.mjs', 'programs.mjs', 'browser.mjs', 'desktop.mjs'].map(n => 'bench/harness/' + n),
      'bench/rc4/host/guard.mjs', 'bench/rc4/host/runtime.mjs',
      ...['Fixture03.cs', 'scene.mjs', 'matrix.mjs', 'judge.mjs', 'guest-helpers.mjs', 'web-target.mjs', 'guest.mjs'].map(n => 'bench/fast-control/interference/' + n),
    ]
    git('ls-files', '--error-unmatch', ...sources)
    for (const s of sources) assert.ok(lstatSync(join(repo, s)).isFile(), '打包源文件缺失 ' + s)
    const plusRel = payload.map(n => 'plus/' + n)
    run('tar.exe', ['-cf', archive, '-C', root, ...rfiles, '-C', repo, ...sources, '-C', join(workTmp, 'build/stage'), ...plusRel, '-C', temp, 'measurement.json'])
    const entries = run('tar.exe', ['-tf', archive]).split(/\r?\n/)
    const expectedEntries = [...rfiles, ...sources, ...plusRel, 'measurement.json']
    assert.deepEqual(entries, expectedEntries, '归档目录表与白名单不符')
    report.archive = sha(archive)

    const vmDoctor = join(main, '.agents/skills/verify-dsh-cua-plus/verify.mjs')
    assert.ok(existsSync(vmDoctor), '主工作树缺少 verify-dsh-cua-plus 技能入口')
    const dRaw = run(process.execPath, [vmDoctor, 'doctor'], { cwd: main })
    writeFileSync(join(req.evidenceDir, 'doctor.json'), dRaw + '\n')
    report.doctor = JSON.parse(dRaw)
    checkDoctor(report.doctor)

    const source = join(share, relative(main, archive))
    const guestScript = 'bench/fast-control/interference/guest.mjs'
    const code = [
      "$ErrorActionPreference='Stop'",
      "if ($env:COMPUTERNAME -ne 'DSH-CUA-WIN11') {throw 'Wrong guest'}",
      "$root=Join-Path $env:LOCALAPPDATA '" + id + "'",
      "$old='C:\\DeepseekHarness'",
      "function Original { @('DeepSeek Harness.exe','resources/app.asar','" + helper + "') | ForEach-Object { (Get-FileHash -LiteralPath (Join-Path $old $_)).Hash } }",
      "$before=@(Original)",
      "if (Test-Path -LiteralPath $root) {throw 'Directory already exists'}",
      "New-Item -Type Directory -Path $root | Out-Null",
      "try {",
      "  $bundle=Join-Path $root 'bundle.tar'",
      "  Copy-Item -LiteralPath '" + source + "' -Destination $bundle",
      "  if ((Get-FileHash -LiteralPath $bundle).Hash -ne '" + report.archive + "') {throw 'Wrong archive'}",
      "  & tar.exe -xf $bundle -C $root",
      "  if ($LASTEXITCODE) { throw 'Unpack failed' }",
      "  & 'C:\\tools\\nodejs\\node.exe' (Join-Path $root '" + guestScript + "') '" + id + "' '" + report.archive + "'",
      "  if ($LASTEXITCODE) { throw 'Missing guest receipt' }",
      "} finally {",
      "  function Remaining { Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and ($_.ExecutablePath -like \"$root\\*\" -or $_.CommandLine -like \"*$root*\") } | Select-Object -ExpandProperty ProcessId }",
      "  $running=@(Remaining)",
      "  if (!$running.Count -and (Resolve-Path -LiteralPath $root).Path -eq (Join-Path $env:LOCALAPPDATA '" + id + "')) { Remove-Item -LiteralPath $root -Recurse -Force }",
      "  $end=@{id='" + id + "';remaining=@(Remaining);cleaned=!(Test-Path -LiteralPath $root);before=$before;after=@(Original)}",
      "  'END:'+($end | ConvertTo-Json -Compress)",
      "}",
    ].join('\n')
    const text = run('pwsh.exe', ['-NoProfile', '-File', vmps, '-Interactive', '-Code', code], { timeout: 900000 })
    const end = text.match(/^END:(.+)$/m)
    assert.ok(end, '缺客户机清理回执')
    report.cleanup = JSON.parse(end[1])
    const body = [...text.matchAll(/^CUA:([A-Za-z0-9+/=]+)\s*$/gm)].map(m => m[1]).join('')
    assert.ok(body, '缺客户机 CUA 回执')
    const raw = Buffer.from(body, 'base64').toString('utf8')
    const g = JSON.parse(raw)
    if (g.images) {
      for (const [name, b64] of Object.entries(g.images)) writeFileSync(join(req.evidenceDir, name + '.png'), Buffer.from(b64, 'base64'))
    }
    delete g.images
    writeFileSync(join(req.evidenceDir, 'guest.json'), json(g))
    report.guestError = g.error ?? null
    report.summary = g.summary ?? null
    assert.equal(report.cleanup.id, id)
    assert.equal(report.cleanup.cleaned, true, '客户机临时目录未清理')
    assert.deepEqual(report.cleanup.remaining, [], '客户机残留进程未清空')
    assert.equal(report.cleanup.before.length, 3)
    assert.deepEqual(report.cleanup.before, report.cleanup.after, '客户机 C:\\DeepseekHarness 原安装哈希变化')
    assert.equal(g.ok, true, '客户机自检未通过（详见 guest.json）')
    assert.equal(g.revision, req.baselineCommit)
    assert.equal(g.buildKind, req.buildKind)
    report.ok = true
  } catch (e) {
    report.error = String(e?.stack ?? e).replace(/(Users[\\/]+)[^\/\n"']+/gi, '$1<REDACTED>')
  } finally {
    try {
      assert.ok(workTmp.startsWith(join(main, 'bench/tmp') + '/') || workTmp.startsWith(join(main, 'bench/tmp') + '\\'))
      rmSync(workTmp, { recursive: true, force: true, maxRetries: 5 })
      report.hostCleaned = !existsSync(workTmp)
      assert.ok(report.hostCleaned)
    } catch (e) { report.cleanupError = String(e); report.ok = false }
    report.finished = new Date().toISOString()
    writeFileSync(join(req.evidenceDir, 'report.json'), json(report))
  }
  if (!report.ok) {
    console.error('实验未通过或未获干净证据：', report.error || report.guestError || report.cleanupError || '')
    process.exitCode = 1
  } else {
    console.log('运行与清理核验完成。证据目录：' + req.evidenceDir + '（注意：须人工核对 PNG 与未覆盖项，不以退出 0 代替全部安全结论）')
  }
}

const invoked = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href
if (invoked) {
  try {
    const req = parseLabRequest(process.argv.slice(2))
    if (req.command === 'plan') process.stdout.write(JSON.stringify(req, null, 2) + '\n')
    else await executeLab(req)
  } catch (e) {
    console.error('参数或授权门拒绝：' + (e?.message ?? e))
    process.exitCode = 2
  }
}
