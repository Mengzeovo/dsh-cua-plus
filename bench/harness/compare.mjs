// 对比两个变体（默认 native 和最新的 plus-*）在每个用例上的关键指标：每个变体取解锁状态下所有运行的中位数。
// 只比同一个环境里的运行（宿主机 host、虚拟机 vm），默认取 DSH_CUA_ENV，再默认 host。
// 用法：node harness/compare.mjs [变体A] [变体B] [--env host|vm]
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { root } from './paths.mjs'

const argv = process.argv.slice(2)
const envAt = argv.indexOf('--env')
const envName = envAt >= 0 ? argv.splice(envAt, 2)[1] : (process.env.DSH_CUA_ENV ?? 'host')
const dir = join(root, 'results', 'runs')
const all = readdirSync(dir).filter(n => n.endsWith('.json')).sort().map(n => JSON.parse(readFileSync(join(dir, n), 'utf8')))
  .filter(r => r.desktop?.locked === false && (r.env ?? 'host') === envName)
const variants = [...new Set(all.map(r => r.variant ?? 'native'))]
const [a = 'native', b = variants.filter(v => v !== 'native').sort().at(-1)] = argv
const median = xs => { const s = xs.filter(x => Number.isFinite(x)).sort((p, q) => p - q); return s.length ? s[Math.floor((s.length - 1) / 2)] : NaN }

/** 每个用例要比的指标：名称 → 从一条记录里取值的函数。 */
const metrics = {
  '01-form-50-setValue': { 总耗时: r => r.totalMs, 每字段p50: r => r.op.p50, 正确数: r => r.correct },
  '01-form-50-typeText': { 总耗时: r => r.totalMs, 每字段p50: r => r.op.p50, 正确数: r => r.correct },
  '02-list-100': { 调用: r => r.callMs, 读树: r => r.attempts.at(-1).ms, 按下: r => r.invokeMs },
  '02-list-1000': { 调用: r => r.callMs, 读树: r => r.attempts.at(-1).ms, 按下: r => r.invokeMs },
  '02-list-3000': { 调用: r => r.callMs, 读树: r => r.attempts.at(-1).ms, 按下: r => r.invokeMs },
  '03-dynamic-500-full': { 反应p50: r => r.reaction.p50, 读树p50: r => r.read.p50 },
  '03-dynamic-500-diff': { 反应p50: r => r.reaction.p50, 读树p50: r => r.read.p50 },
  '03-dynamic-3000-full': { 反应p50: r => r.reaction.p50, 读树p50: r => r.read.p50 },
  '03-dynamic-3000-diff': { 反应p50: r => r.reaction.p50, 读树p50: r => r.read.p50 },
  '06-screenshot-480x360': { 截图p50: r => r.ms.p50 },
  '06-screenshot-1024x768': { 截图p50: r => r.ms.p50 },
  '06-screenshot-1600x1000': { 截图p50: r => r.ms.p50 },
  '07-parallel-shared': { 依次: r => r.sequentialMs, 同时: r => r.parallelMs },
  '07-parallel-separate': { 依次: r => r.sequentialMs, 同时: r => r.parallelMs },
  '08-drag': { 拖拽: r => median(r.rows.map(x => x.dragMs)), 最大偏差: r => Math.max(...r.rows.flatMap(x => [x.downOffPx, x.upOffPx])) },
}
for (const target of ['chromium', 'winforms', 'winforms-dpi', 'wpf']) {
  metrics[`04-matrix-${target}`] = {
    读树: r => r.rows.find(x => x.op === 'read')?.ms,
    生效项: r => r.rows.filter(x => x.effective).length,
  }
}

const fmt = v => Number.isFinite(v) ? (Math.abs(v) >= 100 ? Math.round(v).toString() : (Math.round(v * 10) / 10).toString()) : '—'
console.log(`对比（${envName}）：${a}（A） vs ${b}（B），每格是中位数，括号里是运行次数`)
console.log('| 用例 | 指标 | A | B | B/A |')
console.log('| --- | --- | --- | --- | --- |')
for (const [caseId, fields] of Object.entries(metrics)) {
  const ra = all.filter(r => r.caseId === caseId && (r.variant ?? 'native') === a)
  const rb = all.filter(r => r.caseId === caseId && (r.variant ?? 'native') === b)
  if (!ra.length && !rb.length) continue
  for (const [name, get] of Object.entries(fields)) {
    const pick = rs => median(rs.map(r => { try { return get(r) } catch { return NaN } }))
    const va = pick(ra), vb = pick(rb)
    const ratio = Number.isFinite(va) && Number.isFinite(vb) && va !== 0 ? (vb / va).toFixed(2) : '—'
    console.log(`| ${caseId} | ${name} | ${fmt(va)} (${ra.length}) | ${fmt(vb)} (${rb.length}) | ${ratio} |`)
  }
}
