// 交替运行原版和替换后端（A/B），按 ABBA 顺序排，减少时段差异和预热带来的偏差。
// Node 版，虚拟机里没有 PowerShell 7 也能用；每轮的结果同时写进日志文件。
// 用法：node harness/ab.mjs [--rounds 2] [--variant plus-0.1.0] [--patch <补丁>] [--log <日志>] [用例文件...]
import { spawn } from 'node:child_process'
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const bench = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const option = (name, fallback) => {
  const at = args.indexOf(name)
  if (at < 0) return fallback
  return args.splice(at, 2)[1]
}
const rounds = Number(option('--rounds', '2'))
const variant = option('--variant', 'plus-0.1.0')
const patch = resolve(option('--patch', join(bench, '..', 'dev', 'cua-mcp.patch.yml')))
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const log = resolve(option('--log', join(bench, 'results', 'ab', `ab-${stamp}.log`)))
const cases = args.length ? args : ['cases/02-long-list.test.mjs', 'cases/03-dynamic-button.test.mjs', 'cases/06-screenshot-cost.test.mjs']
mkdirSync(dirname(log), { recursive: true })
const say = line => {
  const text = `${new Date().toTimeString().slice(0, 8)} ${line}`
  console.log(text)
  appendFileSync(log, text + '\n')
}

/** 跑一遍用例；完整输出存到日志旁边，返回通过/失败数、用时和前几条失败。 */
function run(name, round) {
  return new Promise(done => {
    const env = { ...process.env, DSH_CUA_VARIANT: name }
    if (name === 'native') delete env.DSH_CUA_PATCH
    else env.DSH_CUA_PATCH = patch
    const started = Date.now()
    const child = spawn(process.execPath, ['--test', '--test-concurrency=1', ...cases], { cwd: bench, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    child.stdout.on('data', chunk => { out += chunk })
    child.stderr.on('data', chunk => { out += chunk })
    child.on('close', code => {
      const full = log.replace(/\.log$/, '') + `-r${round}-${name}.txt`
      writeFileSync(full, out)
      done({
      code, full,
      pass: /^ℹ pass (\d+)/m.exec(out)?.[1] ?? '?',
      fail: /^ℹ fail (\d+)/m.exec(out)?.[1] ?? '?',
      seconds: Math.round((Date.now() - started) / 1000),
      failures: out.split('\n').filter(line => /^\s*✖ /.test(line)).slice(0, 6),
      })
    })
  })
}

say(`A/B 开始：${rounds} 轮，原版 vs ${variant}；补丁 ${patch}；用例 ${cases.join(' ')}`)
for (let round = 1; round <= rounds; round++) {
  const order = round % 2 === 1 ? ['native', variant] : [variant, 'native']
  for (const name of order) {
    const result = await run(name, round)
    say(`第 ${round} 轮 ${name}：pass ${result.pass} fail ${result.fail}，${result.seconds} 秒`)
    for (const line of result.failures) say('    ' + line.trim())
    if (result.failures.length) say(`    完整输出：${result.full}`)
  }
}
say('A/B 结束')
