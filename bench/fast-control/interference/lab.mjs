#!/usr/bin/env node
// v0.3.0 03 场景计划预览入口。真实 VM/桌面执行未安全接入，已硬禁用；只保留 plan 与离线 replay。
import { resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildScenarioPlan } from './guest-helpers.mjs'

const here = dirname(fileURLToPath(import.meta.url))
export const defaultRepoRoot = resolve(here, '../../..')
export const ALLOWED_BASELINES = Object.freeze({
  v022: 'e417c971cffff76ce776121b6bb4977cb0375591',
  'integration-base': 'c93a15f08c362cfd62e3a61d6ede3fa20c3a60f8',
})
const MODES = ['unattended', 'dual-agent', 'human']
const VALUE_FLAGS = new Set(['--mode', '--rounds', '--baseline', '--evidence-dir', '--build-kind', '--ack-human-protocol', '--human-participant'])
const BOOL_FLAGS = new Set(['--ack-exclusive-lab', '--ack-probe-trace', '--ack-no-simulated-input'])
const DISABLED_MESSAGE = '03 实机真实执行已硬禁用：未安全接入逐场景系统输入/锁屏与 sessionId 核验、PID+创建时间唯一身份与精确授权控制器；任何确认标签均不能授权，仅保留 plan 与离线 replay'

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
  if (!['plan', 'execute'].includes(sub)) throw new Error('未知子命令: ' + sub + '（仅允许 plan 或 execute；execute 已硬禁用）')
  const f = parseFlags(args)
  const mode = f['--mode'] ?? 'unattended'
  if (!MODES.includes(mode)) throw new Error('--mode 仅允许 ' + MODES.join(' / '))
  const rounds = parseRounds(f['--rounds'])
  if (sub === 'execute') throw new Error(DISABLED_MESSAGE)
  return {
    command: 'plan', executeEnabled: false, willTouchVm: false, willTouchDesktop: false, willUseNetwork: false,
    mode, rounds, baseline: f['--baseline'] ?? 'v022', baselines: ALLOWED_BASELINES, repoRoot,
    plannedItems: buildScenarioPlan({ mode, humanLicense: false }),
    ...(mode === 'human' ? { plannedItemsIfHumanLicensed: buildScenarioPlan({ mode, humanLicense: true }) } : {}),
    notes: [
      '本 plan 仅预览计划，不触碰 VM/桌面/网络，不读写用户配置。',
      'execute 已硬禁用：须先接入获批的独占实验控制器并满足逐场景安全不变量后再另行授权，不能靠 CLI 确认标签放行。',
      'T1–T8 计划覆盖全部场景与关键拓扑；做不到安全验证的项显式标 not_covered 并写明原因。',
      '独立判读使用 judge.mjs 与只读 replay.mjs；provenance 非 real-run 不进入实机分类池。',
    ],
  }
}

export async function executeLab() {
  throw new Error(DISABLED_MESSAGE)
}

const invoked = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href
if (invoked) {
  try {
    const req = parseLabRequest(process.argv.slice(2))
    if (req.command === 'plan') process.stdout.write(JSON.stringify(req, null, 2) + '\n')
    else await executeLab(req)
  } catch (e) {
    console.error('请求被拒绝：' + (e?.message ?? e))
    process.exitCode = 2
  }
}
