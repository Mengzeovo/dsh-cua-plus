// 把每个用例最近一次“桌面解锁时”跑出的原版结果复制成基线。宿主机（DSH_CUA_ENV 未设或为 host）写到 results/baseline/，
// 其他环境写到 results/baseline-<环境>/，例如虚拟机是 results/baseline-vm/。用法：node harness/promote-baseline.mjs
import { copyFileSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { root } from './paths.mjs'

const env = process.env.DSH_CUA_ENV ?? 'host'
const runs = join(root, 'results', 'runs')
const baseline = join(root, 'results', env === 'host' ? 'baseline' : `baseline-${env}`)
mkdirSync(baseline, { recursive: true })
const latest = new Map()
for (const name of readdirSync(runs).filter(n => n.endsWith('.json')).sort()) {
  const data = JSON.parse(readFileSync(join(runs, name), 'utf8'))
  if (data.desktop?.locked !== false) continue
  if ((data.env ?? 'host') !== env) continue
  // 基线只收原版（没有替换后端）的结果。
  if ((data.variant ?? 'native') !== 'native') continue
  latest.set(data.caseId, name)
}
for (const [caseId, name] of latest) {
  copyFileSync(join(runs, name), join(baseline, `${caseId}.json`))
  console.log(`${caseId} ← ${name}`)
}
if (!latest.size) console.log('没有解锁状态下的运行结果。')
