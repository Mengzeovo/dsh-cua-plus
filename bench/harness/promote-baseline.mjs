// 把每个用例最近一次“桌面解锁时”跑出的结果复制到 results/baseline/，作为原版基线。用法：node harness/promote-baseline.mjs
import { copyFileSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { root } from './paths.mjs'

const runs = join(root, 'results', 'runs')
const baseline = join(root, 'results', 'baseline')
mkdirSync(baseline, { recursive: true })
const latest = new Map()
for (const name of readdirSync(runs).filter(n => n.endsWith('.json')).sort()) {
  const data = JSON.parse(readFileSync(join(runs, name), 'utf8'))
  if (data.desktop?.locked !== false) continue
  // 基线只收原版（没有替换后端）的结果。
  if ((data.variant ?? 'native') !== 'native') continue
  latest.set(data.caseId, name)
}
for (const [caseId, name] of latest) {
  copyFileSync(join(runs, name), join(baseline, `${caseId}.json`))
  console.log(`${caseId} ← ${name}`)
}
if (!latest.size) console.log('没有解锁状态下的运行结果。')