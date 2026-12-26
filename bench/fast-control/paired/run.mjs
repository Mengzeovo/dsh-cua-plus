import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { reviewABC, sealABC } from './paired.mjs'

const read = path => JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''))
const usage = 'seal <plan.json> | compare <protocol.json> <batch-directory> <witness-sha256>'

export function cli(args) {
  const [command, file, dir, pin] = args
  try {
    if (command === 'seal' && args.length === 2) return { exitCode: 0, report: sealABC(read(file)) }
    if (command === 'compare' && args.length === 4) {
      const report = reviewABC(read(file), dir, pin)
      const verdicts = Object.values(report.scenarios).flatMap(s => [s.speed, s.correctness, s.mainTokenSavings])
      const failed = report.failures.length || verdicts.includes('未通过')
      return { exitCode: failed ? 1 : report.issues.length || verdicts.includes('证据不足') ? 2 : 0, report }
    }
  } catch {
    // 不把 JSON 片段、会话日志或本机路径复制到报告。
    return { exitCode: 2, report: { coverage: '证据不足', issues: ['invalid-plan-protocol-or-witness'] } }
  }
  return { exitCode: 2, report: { coverage: '证据不足', usage } }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { exitCode, report } = cli(process.argv.slice(2))
  process.stdout.write(JSON.stringify(report, null, 2) + '\n')
  process.exitCode = exitCode
}
