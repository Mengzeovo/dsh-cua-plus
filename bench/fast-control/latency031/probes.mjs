// Only imported in the disposable, offline trials worker. Never write an installed or production file.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createRequire, registerHooks } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { offlineVersion } from '../forms-host/offline-version.mjs'

let active
export function mark(kind, at = performance.now() - active?.start) {
  active?.marks.push({ kind, at })
}

// Inject into the in-memory module copy only. Do not guess a boundary after source drift.
function instrument(source, points) {
  for (const [anchor, replacement] of points) {
    assert.equal(source.split(anchor).length, 2, `Expected one diagnostic anchor: ${anchor}`)
    source = source.replace(anchor, () => replacement)
  }
  return `import { mark as latencyMark } from ${JSON.stringify(import.meta.url)};\n${source}`
}

const after = (anchor, kind) => [anchor, `${anchor}\nlatencyMark('${kind}');`]
const before = (anchor, kind) => [anchor, `latencyMark('${kind}'); ${anchor}`]
const runtime = [
  after('async start(cwd) {', 'program.start'),
  before('const handle = this.ctx.subprocess.spawn({', 'program.spawn'),
  after('this.handle = handle;', 'program.child'),
  after('this.ready = true;', 'program.ready'),
  after('evaluation.settled = true;', 'program.finish'),
  ['if (!preserved) drained = await this.terminate();',
    `if (!preserved) { latencyMark('terminate.start'); drained = await this.terminate(); latencyMark('terminate.end'); }`],
  after('async function terminateProcess(handle, graceMs) {', 'terminate.request'),
  before('await Promise.all([handle.done.catch(() => {}), handle.waitForExit()]);', 'terminate.wait'),
  after('await Promise.all([handle.done.catch(() => {}), handle.waitForExit()]);', 'terminate.drain'),
  after('const completed = error ? ledger.failure(output, error) : ledger.success(output, value);', 'program.result'),
]
const plugin = [after('async execute(args, exec) {', 'form.start'), before('return result', 'result.ready')]
const task = [after('} finally {', 'cleanup.start'), after('busy.delete(windowId)', 'cleanup.end')]

export function installProbes() {
  assert.ok(process.versions.electron && !process.type && !active)
  const host = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'))
  offlineVersion(host)
  const modules = new Map([
    [pathToFileURL(host.resolve('@deepseek-ai/dsh-ptc-runtime-node')).href, ['runtime', runtime]],
    [new URL('../../../fast-control/forms/plugin.mjs', import.meta.url).href, ['plugin', plugin]],
    [new URL('../../../fast-control/forms/task.mjs', import.meta.url).href, ['task', task]],
  ])
  const pins = {}
  const hooks = registerHooks({ load(url, context, next) {
    const loaded = next(url, context)
    if (!modules.has(url)) return loaded
    const [key, points] = modules.get(url)
    const source = Buffer.from(loaded.source).toString('utf8')
    pins[key] = createHash('sha256').update(source).digest('hex')
    return { ...loaded, source: instrument(source, points) }
  } })
  return {
    loaded() {
      hooks.deregister()
      assert.deepEqual(Object.keys(pins).sort(), ['plugin', 'runtime', 'task'])
    },
    start(start, kind = 'outer.start') {
      assert.ok(!active)
      active = { start, marks: [] }
      mark(kind, 0)
    },
    mark,
    end(wallMs, kind = 'outer.end') {
      mark(kind, wallMs)
      const { marks } = active
      active = undefined
      return { marks, pins, wallMs }
    },
  }
}
