import { basename } from 'node:path'

// Node 24 test reporter. Keep both nested test and suite failures; never parse localized console totals.
export default async function* report(source) {
  const stack = []
  for await (const { type, data } of source) {
    if (type === 'test:start') stack[data.nesting] = data.name
    if (type === 'test:pass' || type === 'test:fail') {
      const { details, nesting, name, file } = data
      const status = type === 'test:fail' ? 'fail' : data.skip ? 'skip' : data.todo ? 'todo' : 'pass'
      yield JSON.stringify({ kind: details.type, file: basename(file), suite: stack[nesting - 1], name, status,
        ms: details.duration_ms, reason: data.skip || data.todo || details.error?.stack }) + '\n'
    } else if (['test:summary', 'test:stdout', 'test:stderr', 'test:diagnostic'].includes(type)) {
      yield JSON.stringify({ kind: type, data }) + '\n'
    }
  }
}
