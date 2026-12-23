// 纯离线回放：只读 guest.json（或目录内 guest.json），用同一 judge 重算并核对已保存汇总，绝不写文件。
import { readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { evaluateRound } from './judge.mjs'
import { assembleReport } from './guest-helpers.mjs'

export function replayGuest(guest) {
  const mismatches = []
  if (!guest || typeof guest !== 'object' || !Array.isArray(guest.traces)) {
    return { ok: false, mismatches: ['guest.json 缺少 traces 数组，无法回放'] , recomputedGroups: [] }
  }
  const minSamples = guest.summary?.minSamples ?? guest.minSamples ?? 3
  const recomputed = guest.traces.map(t => evaluateRound(t))
  const notCovered = Array.isArray(guest.summary?.notCovered) ? guest.summary.notCovered : []
  const recomputedReport = assembleReport({ executed: recomputed, notCovered, minSamples })

  if (Array.isArray(guest.evaluations)) {
    const byKey = new Map()
    for (const e of guest.evaluations) byKey.set([e.id, e.scenario, e.variant, e.mode].join('|'), e.verdict)
    for (const r of recomputed) {
      const k = [r.id, r.scenario, r.variant, r.mode].join('|')
      if (byKey.has(k) && byKey.get(k) !== r.verdict) {
        mismatches.push('轮次 ' + r.scenario + '/' + r.variant + ' 已存 verdict=' + byKey.get(k) + ' 与重算 ' + r.verdict + ' 不一致')
      }
    }
  }

  const savedGroups = guest.summary?.groups
  if (!Array.isArray(savedGroups)) {
    mismatches.push('guest.summary.groups 缺失，无法核对汇总')
  } else {
    const savedMap = new Map(savedGroups.map(g => [g.key ?? [g.scenario, g.variant, g.mode].join('/'), g]))
    for (const g of recomputedReport.groups) {
      const saved = savedMap.get(g.key)
      if (!saved) { mismatches.push('缺少分组 ' + g.key); continue }
      const savedCls = saved.classification ?? saved.summary?.classification
      const savedCounts = saved.counts ?? saved.summary?.counts
      if (savedCls !== g.summary.classification) {
        mismatches.push('分组 ' + g.key + ' classification 不一致：已存=' + savedCls + '，重算=' + g.summary.classification)
      }
      for (const field of ['total', 'valid', 'pass', 'fail', 'insufficient', 'excludedSynthetic', 'excludedOffline', 'excludedUnknown']) {
        if ((savedCounts?.[field] ?? null) !== (g.summary.counts[field] ?? null)) {
          mismatches.push('分组 ' + g.key + ' counts.' + field + ' 不一致：已存=' + savedCounts?.[field] + '，重算=' + g.summary.counts[field])
        }
      }
      savedMap.delete(g.key)
    }
    for (const leftover of savedMap.keys()) mismatches.push('已存汇总含多余分组 ' + leftover)
  }
  return { ok: mismatches.length === 0, mismatches, recomputedGroups: recomputedReport.groups.map(g => ({ key: g.key, classification: g.summary.classification, counts: g.summary.counts })) }
}

export function resolveGuestPath(input) {
  if (!input) throw new Error('用法：node replay.mjs <guest.json 路径 或 含 guest.json 的目录>')
  const p = resolve(input)
  const st = statSync(p)
  return st.isDirectory() ? join(p, 'guest.json') : p
}

function main() {
  let file
  try { file = resolveGuestPath(process.argv[2]) }
  catch (e) { console.error('回放失败：' + e.message); process.exitCode = 2; return }
  let guest
  try { guest = JSON.parse(readFileSync(file, 'utf8')) }
  catch (e) { console.error('回放失败：无法读取或解析 ' + file + '：' + e.message); process.exitCode = 2; return }
  const result = replayGuest(guest)
  if (!result.ok) {
    console.error('回放不一致（离线重算与已存结论不符，非实机通过证明）：')
    for (const m of result.mismatches) console.error('  - ' + m)
    process.exitCode = 1
    return
  }
  console.log(JSON.stringify({ ok: true, file, traceCount: guest.traces.length, groups: result.recomputedGroups }, null, 2))
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) main()
