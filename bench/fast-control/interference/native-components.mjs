// 离线真实原生组件窄探针：内存编译 checkout 中未修改的 C# 决策类，不建窗口、不发输入。
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
export const defaultRepoRoot = resolve(here, '../../..')
export const V022_COMMIT = 'e417c971cffff76ce776121b6bb4977cb0375591'
const NATIVE_REL = 'upstream/computer-use/cua-windows/native/entry/'
const COMPONENT_FILES = ['WindowActivity.cs', 'OperationPrepare.cs', 'InputGap.cs']

export function buildCombinedSource(bodies, extraSource = '') {
  const usings = new Set(['System', 'System.Collections.Generic', 'System.IO', 'System.Linq', 'System.Threading', 'System.Threading.Tasks', 'System.Runtime.InteropServices'])
  const blocks = []
  for (const raw of [...bodies, extraSource]) {
    if (!raw) continue
    const lines = raw.replace(/\r\n/g, '\n').split('\n')
    const kept = []
    let nsName = null
    for (const line of lines) {
      const u = /^using ([A-Za-z0-9_.]+);\s*$/.exec(line)
      if (u) { usings.add(u[1]); continue }
      const ns = /^namespace ([A-Za-z0-9_.]+);\s*$/.exec(line)
      if (ns) { nsName = ns[1]; continue }
      kept.push(line)
    }
    const body = kept.join('\n')
    blocks.push(nsName ? 'namespace ' + nsName + ' {\n' + body + '\n}' : body)
  }
  const header = [...usings].sort().map(u => 'using ' + u + ';').join('\n')
  return header + '\n\n' + blocks.join('\n\n')
}

const stubSource = [
  'namespace DeepSeek.Cua.Protocol {',
  '  public sealed class NativeFailure(string code, string message) : Exception(message) { public string Code { get; } = code; }',
  '}',
  'namespace DeepSeek.Cua.Windows {',
  '  internal static class Win32 {',
  '    [StructLayout(LayoutKind.Sequential)] internal struct Rect { internal int Left, Top, Right, Bottom; }',
  '  }',
  '}',
].join('\n')

function sha256(s) { return createHash('sha256').update(s).digest('hex') }

function typeTextTransportFact(repoRoot) {
  const text = readFileSync(join(repoRoot, NATIVE_REL + 'Input.cs'), 'utf8').replace(/\r\n/g, '\n')
  const start = text.indexOf('internal static Func<Task> ResolveType(')
  if (start < 0) throw new Error('Input.cs 找不到 ResolveType')
  const open = text.indexOf('{', text.indexOf(')', start))
  let depth = 0, end = open
  for (; end < text.length; end++) { if (text[end] === '{') depth++; else if (text[end] === '}' && --depth === 0) { end++; break } }
  const body = text.slice(start, end)
  return { usesPostMessageWMChar: body.includes('Win32.PostMessage(recipient, 0x0102u'), usesSendInputInResolveType: body.includes('SendInput') }
}

export async function runNativeComponentProbe({ repoRoot = defaultRepoRoot, pwshExe = 'pwsh' } = {}) {
  const bodies = COMPONENT_FILES.map(f => readFileSync(join(repoRoot, NATIVE_REL + f), 'utf8'))
  const harness = readFileSync(join(here, 'NativeHarness.cs'), 'utf8')
  const combined = buildCombinedSource(bodies, stubSource + '\n' + harness)
  if (combined.includes("\n'@\n")) throw new Error('组合源码含 PowerShell here-string 终止符')

  const ps = [
    "$ErrorActionPreference = 'Stop'",
    "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)",
    "$src = @'",
    combined,
    "'@",
    "$WarningPreference = 'SilentlyContinue'",
    'Add-Type -TypeDefinition $src -IgnoreWarnings',
    '[Console]::Out.Write("<<<D3JSON>>>" + [DeepSeek.Cua.Windows.D3NativeProbe]::RunAll())',
  ].join('\n')
  const tmp = join(here, '.tmp-native-' + process.pid + '-' + Math.random().toString(36).slice(2, 8) + '.ps1')
  let r
  try {
    writeFileSync(tmp, ps, 'utf8')
    r = spawnSync(pwshExe, ['-NoProfile', '-NonInteractive', '-File', tmp], { encoding: 'utf8', timeout: 60000, windowsHide: true })
  } finally {
    rmSync(tmp, { force: true })
  }
  if (!r || r.status !== 0) throw new Error('原生组件离线探针执行失败: ' + String(r?.stderr || r?.error?.message || 'unknown').replace(/\u001b\[[0-9;]*m/g, '').slice(0, 4000))
  const out = String(r.stdout)
  const marker = out.lastIndexOf('<<<D3JSON>>>')
  if (marker < 0) throw new Error('探针输出缺 JSON 标记: ' + out.slice(0, 500))
  const data = JSON.parse(out.slice(marker + '<<<D3JSON>>>'.length).trim())

  const filesMatch = {}
  for (let i = 0; i < COMPONENT_FILES.length; i++) {
    const rel = NATIVE_REL + COMPONENT_FILES[i]
    const g = spawnSync('git', ['show', V022_COMMIT + ':' + rel], { cwd: repoRoot, encoding: 'utf8', timeout: 15000, windowsHide: true })
    const norm = s => String(s ?? '').replace(/\r\n/g, '\n')
    filesMatch[rel] = g.status === 0 ? norm(g.stdout) === norm(bodies[i]) : false
  }
  return {
    compileOk: true,
    sourcesSha256: Object.fromEntries(COMPONENT_FILES.map((f, i) => [f, sha256(bodies[i])])),
    baselineCommit: V022_COMMIT,
    baselineV022Match: { all: Object.values(filesMatch).every(Boolean), files: filesMatch },
    typeTextTransport: typeTextTransportFact(repoRoot),
    ...data,
  }
}

// 将真实 WindowActivity 的批内两步回放结果转为判据可消费的 trace（明确标 offline-real-component）。
export function offlineBatchBridge(bt) {
  const noticeRows = (bt.takeAtBatchEnd ?? []).map((n, i) => ({
    observedAt: bt.takeAtBatchEndClock + i,
    appHandle: n.AppHandle, windowId: String(n.WindowId), source: n.Source === 'external-input' ? 'external-input' : 'agent',
  }))
  const aHandle = bt.takeAtBatchEnd?.[0]?.AppHandle ?? 'appB'
  const bId = bt.takeAtBatchEnd?.[0]?.WindowId ?? '202'
  const hwndB = Number(bId) || 202
  return {
    id: 'offline-component-batch-two-step',
    scenario: 'T5', variant: 'offline-window-activity-two-step',
    topology: { kind: 'cross-app-native' },
    mode: 'human-controlled',
    provenance: { kind: 'offline-real-component', buildKind: 'native-component-harness', simulatedUserInput: false, label: '真实 WindowActivity 批内回放' },
    coverage: { humanInterventionAuthorized: false },
    clock: { domain: 'fake-tick64-ms', aligned: true },
    windows: { A: { role: 'A', hwnd: 101, windowId: '101', appHandle: 'appA' }, B: { role: 'B', hwnd: hwndB, windowId: bId, appHandle: aHandle } },
    runWindow: { startAt: 1000, endAt: 1310 },
    actions: [
      { id: 'step1', batchId: 'b1', stepIndex: 0, targetRole: 'B', windowId: bId, hwnd: hwndB, method: 'setValue', treeReadAt: bt.step1ObserveClock - 5, intentAt: bt.step1ObserveClock, dispatchAt: bt.step1ObserveClock + 10, replyAt: bt.step1ObserveClock + 20, result: { dispatched: true, foregroundChanged: false }, errorCode: null },
      { id: 'step2', batchId: 'b1', stepIndex: 1, targetRole: 'B', windowId: bId, hwnd: hwndB, method: 'setValue', treeReadAt: 1240, intentAt: 1250, dispatchAt: bt.step2DispatchClock, replyAt: bt.step2DispatchClock, result: { dispatched: true, foregroundChanged: false }, errorCode: null },
    ],
    receipts: [{ seq: 1, eventAt: bt.externalTouchClock, observedAt: bt.externalTouchClock, hwnd: hwndB, windowHwnd: hwndB, windowRole: 'B', via: 'MouseDown', actorKind: 'external-input' }],
    nativePosts: null,
    foreground: { initialHwnd: 101, trajectory: [] },
    notices: { observed: 'native-take', rows: noticeRows },
    interventions: [],
    outcome: { status: 'completed', stopReason: null, stopReasonObserved: true, reportedAsTakeover: false, isolationClaimed: false, completedSteps: ['step1', 'step2'], expectedSteps: ['step1', 'step2'] },
  }
}
