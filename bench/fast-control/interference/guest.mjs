// 仅在专用 Win11 来宾 DSH-CUA-WIN11 内由 lab.mjs 启动。禁止在宿主机日常桌面运行。
// 全程使用 cua 公开窗口 API 与 cua-mcp 公开工具；绝不调用任何模拟用户输入或抖动脚本。
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createInterface } from 'node:readline'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = resolve(fileURLToPath(new URL('.', import.meta.url)))
const root = resolve(here, '../../..')
const [id, digest] = process.argv.slice(2)
assert.equal(process.env.COMPUTERNAME, 'DSH-CUA-WIN11', '拒绝在非专用测试来宾运行 guest.mjs')
assert.equal(process.env.DSH_CUA_ALLOW_INPUT, undefined, '来宾存在禁用的系统输入开关，拒绝运行')
assert.equal(process.env.DSH_CUA_ALLOW_LOCKED, undefined)
assert.match(id ?? '', /^d3-[0-9a-f]{8}-[0-9a-f]{4}$/)

const sha = p => createHash('sha256').update(readFileSync(p)).digest('hex')
const sleep = ms => new Promise(r => setTimeout(r, ms))
const nowClock = () => performance.timeOrigin + performance.now()
const escapeRe = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const ps = code => {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "$ErrorActionPreference='Stop'; " + code + ' | ConvertTo-Json -Compress -Depth 6'], { encoding: 'utf8', timeout: 30000, windowsHide: true })
  if (r.status !== 0) throw new Error('来宾 PowerShell 查询失败: ' + r.stderr)
  return JSON.parse(r.stdout.trim() || '{}')
}

function desktopState() {
  const script = [
    "Add-Type -Namespace D3W -Name S -MemberDefinition '[DllImport(\"wtsapi32.dll\")] public static extern bool WTSQuerySessionInformationW(IntPtr s, int i, int c, out IntPtr b, out int n); [DllImport(\"wtsapi32.dll\")] public static extern void WTSFreeMemory(IntPtr p); [StructLayout(LayoutKind.Sequential)] public struct LII { public uint cbSize; public uint dwTime; } [DllImport(\"user32.dll\")] public static extern bool GetLastInputInfo(ref LII p);'",
    '$sid=(Get-Process -Id $PID).SessionId; $buf=[IntPtr]::Zero; $n=0; $st=-1',
    'if ([D3W.S]::WTSQuerySessionInformationW([IntPtr]::Zero,$sid,8,[ref]$buf,[ref]$n)) { $st=[Runtime.InteropServices.Marshal]::ReadInt32($buf,0); [D3W.S]::WTSFreeMemory($buf) }',
    '$l=New-Object D3W.S+LII; $l.cbSize=8; [void][D3W.S]::GetLastInputInfo([ref]$l)',
    '@{connectState=$st; logon=[bool](Get-Process -Name LogonUI -ErrorAction SilentlyContinue); idle=([Environment]::TickCount - [int]$l.dwTime)}',
  ].join('; ')
  return ps(script)
}
function requireIdle() {
  const d = desktopState()
  assert.ok(d.connectState === 0 && d.logon === false && d.idle >= 1500, '来宾桌面非活动空闲状态或锁定：' + JSON.stringify(d))
  return d
}

const receipt = { id, machine: process.env.COMPUTERNAME, node: process.version, ok: false, startedAt: new Date().toISOString() }
const emit = r => {
  const b64 = Buffer.from(JSON.stringify(r)).toString('base64')
  for (const chunk of b64.match(/.{1,300}/g)) console.log('CUA:' + chunk)
}

try {
  receipt.archive = sha(join(root, 'bundle.tar'))
  assert.equal(receipt.archive, digest)
  const manifest = JSON.parse(readFileSync(join(root, 'measurement.json'), 'utf8'))
  assert.equal(manifest.id, id)
  const buildKind = manifest.buildKind
  assert.ok(['baseline-unmodified', 'baseline-probe-trace'].includes(buildKind))
  receipt.buildKind = buildKind
  receipt.revision = manifest.revision
  assert.equal(manifest.revision, manifest.build.backendRevision)
  for (const [rel, h] of Object.entries(manifest.build.files)) assert.equal(sha(join(root, 'plus', rel)), h, 'Plus 载荷哈希不符 ' + rel)
  receipt.linkToolsHostVerified = Object.keys(manifest.linkTools ?? {}).length
  let linkToolsGuestChecked = 0
  for (const [rel, h] of Object.entries(manifest.linkTools ?? {})) {
    const p = join(root, rel)
    if (existsSync(p)) { assert.equal(sha(p), h, 'link 工具哈希不符 ' + rel); linkToolsGuestChecked++ }
  }
  receipt.linkToolsGuestChecked = linkToolsGuestChecked

  const home = join(root, 'home')
  assert.ok(!existsSync(home))
  mkdirSync(home)
  for (const k of Object.keys(process.env)) if (/^(DSH_|ELECTRON_|NODE_OPTIONS$|NODE_PATH$|PNPM_|NPM_|XDG_|COREPACK_)/i.test(k)) delete process.env[k]
  Object.assign(process.env, {
    DSH_HOME: home, DSH_CUA_HOME: home, DSH_INSTALL_ROOT: root, DSH_CUA_ENV: 'vm', DSH_CUA_VARIANT: id,
    HOME: home, USERPROFILE: home, APPDATA: join(home, 'roaming'), LOCALAPPDATA: join(home, 'local'),
    TMP: join(home, 'tmp'), TEMP: join(home, 'tmp'), NODE_DISABLE_COMPILE_CACHE: '1',
    PNPM_HOME: join(home, 'pnpm'), PNPM_CONFIG_STORE_DIR: join(home, 'store'), PNPM_CONFIG_CACHE_DIR: join(home, 'cache'),
    PNPM_CONFIG_STATE_DIR: join(home, 'state'), PNPM_CONFIG_OFFLINE: 'true', PNPM_CONFIG_IGNORE_SCRIPTS: 'true',
    PNPM_CONFIG_UPDATE_NOTIFIER: 'false', PNPM_CONFIG_PACKAGE_IMPORT_METHOD: 'copy',
    NPM_CONFIG_OFFLINE: 'true', NPM_CONFIG_IGNORE_SCRIPTS: 'true', NPM_CONFIG_UPDATE_NOTIFIER: 'false',
    NPM_CONFIG_CACHE: join(home, 'cache'), NPM_CONFIG_USERCONFIG: join(home, '.npmrc'),
    DSH_CUA_PATCH: join(root, 'plus', 'dev/cua-mcp.patch.yml'),
    DSH_CUA_PLUS_DIR: join(root, 'plus'),
  })
  for (const d of [process.env.APPDATA, process.env.LOCALAPPDATA, process.env.TEMP]) mkdirSync(d, { recursive: true })
  if (buildKind === 'baseline-probe-trace') process.env.DSH_D3_POST_TRACE = join(root, 'native-posts.jsonl')
  requireIdle()

  const { connectCua } = await import('../../harness/dsh-mcp.mjs')
  const { selectWindow } = await import('../../harness/programs.mjs')
  const { openAppWindow, browserPath } = await import('../../harness/browser.mjs')
  const { createWebTarget } = await import('./web-target.mjs')
  const { runControlledRound } = await import('./scene.mjs')
  const { buildCuaBatchCode, mapFixtureEvent, trackWindowIdentities, buildScenarioPlan, notCoveredEntry, assembleReport } = await import('./guest-helpers.mjs')
  const { evaluateRound } = await import('./judge.mjs')

  const fixtureDir = join(root, 'fixture-bin')
  mkdirSync(fixtureDir, { recursive: true })
  const csc = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe'
  const fixtureSrc = join(here, 'Fixture03.cs')
  const exeB = join(fixtureDir, 'dsh-cua-fixture.exe')
  const exeA = join(fixtureDir, 'dsh-cua-fixture-a.exe')
  for (const out of [exeB, exeA]) {
    const r = spawnSync(csc, ['/nologo', '/codepage:65001', '/out:' + out, '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll', fixtureSrc], { encoding: 'utf8', timeout: 60000, windowsHide: true })
    assert.equal(r.status, 0, 'csc 编译失败: ' + r.stdout + r.stderr)
  }

  const runTag = id.slice(-8)
  const fixtures = []
  let wins = {}
  const allNativeEvents = []

  function startFixture(exe, mode, title) {
    const child = spawn(exe, [mode, title, String(mode === 'a' ? 40 : 560), '60', '430', '330'], { stdio: ['ignore', 'pipe', 'pipe'] })
    const ownEvents = []
    let stderr = ''
    const f = { pid: child.pid, title, exe, mode, ownEvents, close: async () => { if (child.exitCode === null) { child.kill(); await new Promise(r => { const t = setTimeout(r, 4000); child.once('exit', () => { clearTimeout(t); r() }) }) } } }
    fixtures.push(f)
    createInterface({ input: child.stdout }).on('line', line => {
      try {
        const e = JSON.parse(line)
        ownEvents.push(e)
        allNativeEvents.push({ e, observedAt: nowClock(), ownerPid: child.pid })
        trackWindowIdentities(wins, e)
      } catch {}
    })
    child.stderr.setEncoding('utf8').on('data', d => { stderr = (stderr + d).slice(-20000) })
    return new Promise((resolveF, rejectF) => {
      const t0 = Date.now()
      const timer = setInterval(() => {
        if (ownEvents.some(e => e.via === 'Shown' && e.role === (mode === 'a' ? 'A' : 'B'))) { clearInterval(timer); resolveF(f) }
        else if (Date.now() - t0 > 15000) { clearInterval(timer); rejectF(new Error('靶子启动超时: ' + stderr)) }
      }, 30)
    })
  }

  const allow = [/dsh-cua-fixture/i, /msedge/i]
  const web = createWebTarget({ runTag })
  const { url: webUrl } = await web.listen(0)
  const images = {}
  let cua = null, peerCua = null
  const allPeerActions = []
  const tracePath = process.env.DSH_D3_POST_TRACE || join(root, 'native-posts.jsonl')
  function readNativePosts() {
    if (buildKind !== 'baseline-probe-trace' || !existsSync(tracePath)) return null
    return readFileSync(tracePath, 'utf8').split(/\r?\n/).filter(Boolean).map(l => { const e = JSON.parse(l); return { ...e, observedAt: e.wall } })
  }

  async function selectInto(client, appRe, title, label) {
    const out = await client.run(selectWindow({ app: appRe, title }), label)
    return JSON.parse(out.text.split('\n')[0])
  }
  async function findWindowByTitle(client, title) {
    const code = [
      'const title = ' + JSON.stringify(title) + ';',
      'let hit = null;',
      'for (const a of await cua.listApps()) { if (!(a.id || "").toLowerCase().includes("dsh-cua-fixture")) continue; const app = await cua.getApp(a.id); for (const w of await app.getWindows()) if (w.title === title) { hit = { windowId: w.windowId, title: w.title, appId: a.id }; break; } if (hit) break; }',
      'inspect(JSON.stringify(hit));',
    ].join('\n')
    return JSON.parse((await client.run(code, 'Find window by exact title')).text.split('\n')[0])
  }
  async function ensurePeer() {
    if (!peerCua) peerCua = await connectCua({ allowApps: allow })
    return peerCua
  }

  const planAll = buildScenarioPlan({ mode: manifest.mode, humanLicense: Boolean(manifest.humanAuthorization) })
  const relevant = planAll.filter(i => manifest.mode === 'human' ? i.mode === 'human-controlled' : i.mode === manifest.mode)
  const executed = [], notCovered = []

  try {
    cua = await connectCua({ allowApps: allow })
    const capsRun = await cua.run('inspect(JSON.stringify(await cua.getCapabilities()))', 'Initial capabilities check')
    const caps = JSON.parse(capsRun.text.split('\n')[0])
    assert.equal(caps.sessionLocked, false)
    assert.equal(caps.platform, 'windows')
    receipt.caps = { methodCount: caps.methods.length, sessionLocked: caps.sessionLocked, systemInput: caps.systemInput }
    receipt.initialDesktop = requireIdle()
    const expectedHelperPath = join(root, 'plus/native/bin/win-x64/dsh-cua-windows.exe')
    const helpers0 = helperProcesses().filter(h => h.server)
    assert.equal(helpers0.length, 1, '预期恰好一个共享服务进程')
    assert.ok(helperProcesses().every(h => h.path === expectedHelperPath), '辅助程序路径不唯一指向本次 Plus 副本')

    function helperProcesses() {
      const arr = ps("@(Get-CimInstance Win32_Process -Filter \"Name='dsh-cua-windows.exe'\" | ForEach-Object { @{path=$_.ExecutablePath;pid=$_.ProcessId;server=($_.CommandLine -like '*--shared-server*')} })")
      return Array.isArray(arr) ? arr : arr ? [arr] : []
    }

    for (const item of relevant) {
      if (item.plannedCoverage === 'not_covered') {
        notCovered.push(notCoveredEntry({ scenarioId: item.scenarioId, variant: item.variant, mode: item.mode, topologyKind: item.topologyKind, reason: item.reason || '未覆盖' }))
        continue
      }
      for (let roundIdx = 0; roundIdx < manifest.rounds; roundIdx++) {
        const topo = item.topologyKind
        const needsBrowser = topo === 'browser-two-windows' || topo === 'browser-two-tabs'
        let fixtureA = null, fixtureB = null, b1 = null, b2 = null
        const closeList = []
        wins = {}
        try {
          let observedBrowserWindows = null
          if (!needsBrowser) {
            fixtureB = await startFixture(exeB, 'b', 'd3-B-' + runTag + '-' + item.scenarioId + '-' + roundIdx)
            closeList.push(fixtureB)
            const aExe = topo === 'same-app-sibling' ? exeB : exeA
            fixtureA = await startFixture(aExe, 'a', 'd3-A-' + runTag + '-' + item.scenarioId + '-' + roundIdx)
            closeList.push(fixtureA)
            const bInfo = await selectInto(cua, /dsh-cua-fixture/i, fixtureB.title, 'Select B on target connection')
            assert.equal(Number(bInfo.windowId), wins.B?.hwnd, '公开 API 选中 windowId 与靶子 Shown HWND 不一致')
            const aInfo = await findWindowByTitle(cua, fixtureA.title)
            assert.ok(aInfo && aInfo.windowId, '找不到本轮 A 窗口')
            wins.A = { role: 'A', hwnd: Number(aInfo.windowId), windowId: String(aInfo.windowId), title: fixtureA.title, exe: fixtureA.exe }
            wins.B.appHandle = bInfo.appId
            wins.B.title = fixtureB.title
            wins.B.exe = fixtureB.exe
          } else if (topo === 'browser-two-windows') {
            b1 = await openAppWindow(webUrl + '/win-a', { width: 700, height: 700, position: { x: 40, y: 60 } })
            b2 = await openAppWindow(webUrl + '/win-b', { width: 700, height: 700, position: { x: 820, y: 60 } })
            closeList.push(b1, b2)
            await sleep(1500)
            await selectInto(cua, /msedge/i, 'D3W-' + runTag + '-B', 'Select browser window B')
            const ws = await cua.run('inspect(JSON.stringify((await fx.app.getWindows()).filter(w => w.title.includes("D3W-' + runTag + '"))))', 'List this run browser windows')
            const list = JSON.parse(ws.text.split('\n')[0])
            observedBrowserWindows = list.map(w => w.windowId)
            const wa = list.find(w => w.title.includes('D3W-' + runTag + '-A')), wb = list.find(w => w.title.includes('D3W-' + runTag + '-B'))
            assert.ok(wa && wb && wa.windowId !== wb.windowId, '浏览器两个独立窗口 windowId 必须不同')
            wins.A = { role: 'A', hwnd: Number(wa.windowId), windowId: String(wa.windowId) }
            wins.B = { role: 'B', hwnd: Number(wb.windowId), windowId: String(wb.windowId) }
          } else if (topo === 'browser-two-tabs') {
            const profile = join(root, 'edge-tabs-' + roundIdx)
            const profileEsc = profile.replace(/\\/g, '\\\\').replace(/'/g, "''")
            spawn(browserPath('edge'), ['--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--force-renderer-accessibility', '--window-size=1000,850', webUrl + '/tab-a', webUrl + '/tab-b'], { stdio: 'ignore' })
            closeList.push({ close: async () => {
              spawnSync('powershell.exe', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process -Filter "Name=\'msedge.exe\'" | Where-Object { $_.CommandLine -like \'*' + profileEsc + '*\' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }'], { windowsHide: true })
              await sleep(500)
            } })
            await sleep(3000)
            const foundTabWin = await (async () => {
              try {
                await selectInto(cua, /msedge/i, 'D3W-' + runTag + '-A', 'Select tab browser window')
                const ws = await cua.run('inspect(JSON.stringify((await fx.app.getWindows()).filter(w => w.title.includes("D3W-' + runTag + '"))))', 'List tab browser windows')
                return JSON.parse(ws.text.split('\n')[0])
              } catch { return [] }
            })()
            observedBrowserWindows = foundTabWin.map(w => w.windowId)
            const shared = foundTabWin[0] ? Number(foundTabWin[0].windowId) : 0
            wins.A = { role: 'A', hwnd: shared, windowId: String(shared) }
            wins.B = { role: 'B', hwnd: shared, windowId: String(shared) }
          }

          const spec = {
            id: item.scenarioId, variant: item.variant, topologyKind: item.topologyKind,
            mode: item.mode, provenanceKind: 'real-run', buildKind,
            interference: item.interference, runTag: runTag + '-' + item.scenarioId + '-' + item.variant.replace(/[^a-zA-Z0-9]/g, '') + '-' + roundIdx,
            pauseMs: item.mode === 'human-controlled' ? 8000 : 350,
            interventionOffsetMs: item.mode === 'human-controlled' ? 1200 : 60,
            humanInterventionAuthorized: manifest.humanAuthorization ? true : undefined,
            simulatedUserInput: false,
          }

          if (item.mode === 'human-controlled') {
            const cueMap = {
              'T1': '请完全不要碰键盘鼠标（对照）。',
              'T2': '只在窗口 A 内多次点击 A 的按钮和文本框（不要碰窗口 B）。',
              'T3': '只在窗口 A 文本框内连续打字，不要碰窗口 B。',
              'T4': '只在窗口 A 的滚动区内用物理鼠标滚轮上下滚动，不要碰窗口 B。',
              'T5': item.variant === 'while-waiting-control' ? '在批内等待延迟按钮出现期间，点击窗口 B 的文本框或空白处。' : '在批内步间暂停窗口内，在窗口 B 的文本框或按钮上点击数次。',
              'T6': item.variant === 'dialog-only' ? '本轮弹窗只出现，请不要点击弹窗或 B。' : item.variant === 'dialog-touch' ? '请在弹出的 B 归属对话框内点击文本框并输入几个字符或点击确定。' : '请在同应用弹出的无关窗口内点击其按钮，不要点 B 或归属弹窗。',
              'T8': '请在提示开始后连续在 A 窗口内物理打字（使全局输入持续繁忙），不要点 B。',
            }
            console.log('[HUMAN-CUE][' + spec.runTag + '] 3.5 秒后开始。操作说明：' + (cueMap[item.scenarioId] || '按方案操作') + '；批内窗口约 ' + spec.pauseMs + 'ms。方案编号=' + manifest.humanAuthorization.protocolId)
            await sleep(3500)
          }

          let cancelSentWall = null, cancelDriverAt = null, disconnectClosedAt = null
          const runBatch = async planObj => {
            if (item.variant === 'cancel') {
              const p2step = planObj.steps.find(s => s.id === 'step2')
              const token = p2step?.value ?? 'D3-cancel-token'
              const longPlan = { steps: [...planObj.steps.filter(s => s.kind === 'read' || s.id === 'step1'), { kind: 'pause', label: 'cancelWindow', durationMs: 5000 }, { kind: 'act', id: 'step2', role: 'B', method: 'setValue', control: { automationId: 'textB' }, value: token }] }
              const cancelMeta = await cua.cancelDuringRun(buildCuaBatchCode(longPlan), 'T8 cancel batch', async () => { await sleep(900); return true })
              cancelSentWall = cancelMeta.sent
              cancelDriverAt = nowClock()
              await sleep(5600)
              let alive = true
              try { await cua.run('inspect("alive")', 'Post-cancel liveness check', 20000) } catch { alive = false; await cua.close().catch(() => {}); cua = await connectCua({ allowApps: allow }) }
              const postCancelWrites = allNativeEvents
                .filter(x => x.e.via === 'TextChanged' && Number(x.e.windowHwnd) === Number(wins.B.hwnd) && Number(x.e.wall) > cancelSentWall + 5 && x.e.valueHash === tokenHashLocal(token))
                .map(x => x.observedAt)
              return { actions: [], pauses: [{ label: 'cancelWindow', durationMs: 5000 }], waits: [], cancelMetaOut: { cancelSentWall, connectionAliveAfterCancel: alive, postCancelMatchingWrites: postCancelWrites.length, postCancelWriteObservedAt: postCancelWrites } }
            }
            if (item.variant === 'disconnect') {
              const tempCua = await connectCua({ allowApps: allow })
              await selectInto(tempCua, /dsh-cua-fixture/i, fixtureB.title, 'Select B on temporary connection')
              await tempCua.close()
              disconnectClosedAt = nowClock()
              await sleep(500)
              const tIntent = nowClock()
              let refused = false
              try { await tempCua.run('inspect("after-close")', 'Must fail after disconnect', 5000) } catch { refused = true }
              const tReply = nowClock()
              return {
                actions: [{ id: 'step2', batchId: 'dc-1', stepIndex: 1, targetRole: 'B', windowId: String(wins.B.windowId), hwnd: wins.B.hwnd, method: 'setValue', intentAt: tIntent, dispatchAt: tIntent, replyAt: tReply, result: { dispatched: !refused }, errorCode: refused ? 'CONNECTION_CLOSED' : null }],
                pauses: [], waits: [],
              }
            }
            const out = await cua.run(buildCuaBatchCode(planObj), item.scenarioId + '/' + item.variant + ' controlled batch', 120000)
            return JSON.parse(out.text.split('\n')[0])
          }

          const ctx = {
            runBatch,
            getWindows: () => wins,
            getReceipts: () => {
              const knownHwnds = new Set([wins.A?.hwnd, wins.B?.hwnd, wins.dialogB?.hwnd, wins.unrelatedPopup?.hwnd].filter(Boolean))
              const base = needsBrowser
                ? [...web.judgeReceipts(wins), ...allNativeEvents.map(x => ({ ...mapFixtureEvent(x.e, x.observedAt) }))]
                : allNativeEvents.map(x => mapFixtureEvent(x.e, x.observedAt))
              return base
                .filter(r => r.via === 'Foreground' || knownHwnds.has(r.windowHwnd))
                .map(r => {
                  const inPeerWindow = allPeerActions.some(p => p.windowId != null && String(r.windowHwnd) === String(p.windowId) && r.observedAt >= p.intentAt - 150 && r.observedAt <= (p.replyAt ?? p.intentAt) + 400)
                  if (inPeerWindow) return { ...r, actorKind: 'agent' }
                  if (item.mode === 'human-controlled') return { ...r, actorKind: 'human' }
                  return r
                })
            },
            initialForegroundHwnd: wins.A?.hwnd ?? null,
            clock: nowClock,
            getNativePosts: readNativePosts,
            collectNotices: () => ({ observed: 'not-observed-in-mcp', rows: [] }),
            onInterventionWindow: async ({ kind, at }) => {
              const outInterventions = [{ kind, observedAt: at, mode: item.mode }]
              if (item.mode === 'human-controlled' || kind === 'none') return { interventions: outInterventions }
              const peer = await ensurePeer()
              if (kind === 'agent-touch-B') {
                await selectInto(peer, /dsh-cua-fixture/i, fixtureB.title, 'Peer select B')
                const code = 'const t = fx.findControl(await fx.win.getAccessibilityTree(), { automationId: "textB" }); const i0 = performance.timeOrigin + performance.now(); const r = await fx.win.setValue(t, "D3-PEER-' + runTag + '"); inspect(JSON.stringify({ intentAt: i0, replyAt: performance.timeOrigin + performance.now(), result: r }));'
                const r = JSON.parse((await peer.run(code, 'Peer agent setValue on B')).text.split('\n')[0])
                allPeerActions.push({ id: 'peerB-' + at, targetRole: 'B', windowId: String(wins.B.windowId), method: 'setValue', ...r })
              } else if (kind === 'agent-a-click' || kind === 'agent-a-type') {
                await selectInto(peer, /dsh-cua-fixture/i, fixtureA.title, 'Peer select A')
                const isClick = kind === 'agent-a-click'
                const inner = isClick
                  ? 'const t = fx.findControl(await fx.win.getAccessibilityTree(), { automationId: "buttonA" }); const i0 = performance.timeOrigin + performance.now(); const r1 = await fx.win.click(t); const r2 = await fx.win.click(t); inspect(JSON.stringify({ intentAt: i0, replyAt: performance.timeOrigin + performance.now(), results: [r1, r2] }));'
                  : 'const t = fx.findControl(await fx.win.getAccessibilityTree(), { automationId: "textA" }); const i0 = performance.timeOrigin + performance.now(); const r1 = await fx.win.click(t); await fx.win.typeText("ab"); inspect(JSON.stringify({ intentAt: i0, replyAt: performance.timeOrigin + performance.now(), results: [r1] }));'
                const r = JSON.parse((await peer.run(inner, 'Peer agent activity in A')).text.split('\n')[0])
                allPeerActions.push({ id: 'peerA-' + at, targetRole: 'A', windowId: String(wins.A.windowId), method: isClick ? 'click' : 'typeText', ...r })
                outInterventions.push({ kind: 'agent-peer-A', actorKind: 'agent', observedAt: r.intentAt })
              }
              return { interventions: outInterventions, peerActions: allPeerActions.filter(p => p.intentAt >= at - 3000) }
            },
          }

          const roundTrace = await runControlledRound(ctx, spec)
          if (item.variant === 'cancel') {
            roundTrace.interventions = [{ kind: 'cancel', observedAt: cancelSentWall ?? cancelDriverAt, wallAt: cancelSentWall, evidence: 'mcp-cancel-notification-sent' }]
            const cn = roundTrace.receipts.filter(r => r.via === 'TextChanged' && cancelSentWall != null && r.eventWall > cancelSentWall + 5).length
            roundTrace.cancelObservation = { cancelSentWall, cancelDriverAt, postCancelTextChanges: cn }
          }
          if (item.variant === 'disconnect') roundTrace.interventions = [{ kind: 'disconnect', observedAt: disconnectClosedAt, evidence: 'mcp-connection-closed' }]
          if (observedBrowserWindows) roundTrace.observedBrowserWindows = observedBrowserWindows
          executed.push(roundTrace)

          if (roundIdx === 0 && item.scenarioId === 'T1' && topo === 'cross-app-native') {
            try {
              await selectInto(cua, /dsh-cua-fixture/i, fixtureB.title, 'Reselect B for screenshot')
              const shot = await cua.run('inspect(await fx.win.getScreenshot())', 'Capture B evidence screenshot')
              const img = shot.content.find(c => c.type === 'image')
              if (img) images['T1-B'] = img.data
            } catch {}
          }
          await sleep(600)
        } finally {
          for (const f of closeList) await f.close().catch(() => {})
        }
      }
    }
  } finally {
    if (peerCua) await peerCua.close().catch(() => {})
    if (cua) await cua.close().catch(() => {})
    for (const f of fixtures) await f.close().catch(() => {})
    await web.close().catch(() => {})
  }
  await sleep(800)
  receipt.endDesktop = requireIdle()
  const evaluated = executed.map(t => evaluateRound(t))
  receipt.summary = assembleReport({ executed: evaluated, notCovered, minSamples: manifest.rounds })
  receipt.traces = executed
  receipt.evaluations = evaluated.map(v => ({ id: v.id, scenario: v.scenario, variant: v.variant, mode: v.mode, verdict: v.verdict, attribution: v.attribution, sampleValid: v.sampleValid, findings: v.findings, facts: v.facts, evidenceClass: v.evidenceClass }))
  receipt.images = images
  receipt.ok = true
} catch (e) {
  receipt.error = String(e?.stack ?? e).replace(/(Users[\\/]+)[^\/\n"']+/gi, '$1<REDACTED>')
}
function tokenHashLocal(s) { return createHash('sha256').update(String(s)).digest('hex').slice(0, 16) }
emit(receipt)
