const wrapperEntryAt = performance.now()
process.stdout.write(JSON.stringify({ phase: 'entry' }) + '\n')

// Must have zero static imports above so wrapperEntryAt is the first executed statement.
const marks = []
const state = {
  wrapperEntryAt,
  timeOrigin: performance.timeOrigin,
  scriptEndResources: null,
  beforeExitFirstAt: null,
  beforeExitLastAt: null,
  exitAt: null,
  exitCode: null,
  importError: null,
}
globalThis.__envelopeMarks = marks
globalThis.__envelopeMark = (kind, detail) => {
  const at = performance.now()
  marks.push(detail ? { kind, at, ...detail } : { kind, at })
  if (kind === 'script.end' && !state.scriptEndResources) state.scriptEndResources = process.getActiveResourcesInfo()
}

const fs = await import('node:fs')
const { registerHooks } = await import('node:module')
const outPath = process.env.ENVELOPE_MARKS_PATH
if (!outPath) throw new Error('ENVELOPE_MARKS_PATH is required for envelope worker')

const instrument = await import(new URL('./instrument.mjs', import.meta.url).href)
const trialsUrl = new URL('../../forms-host/trials.mjs', import.meta.url).href
const harnessUrl = new URL('../../forms-host/harness.mjs', import.meta.url).href
const hooks = registerHooks({ load: instrument.createLoadTransform(trialsUrl, harnessUrl) })

process.on('beforeExit', () => {
  if (state.beforeExitFirstAt === null) state.beforeExitFirstAt = performance.now()
  state.beforeExitLastAt = performance.now()
})
process.on('exit', code => {
  state.exitAt = performance.now()
  state.exitCode = code
  try {
    fs.writeFileSync(outPath, JSON.stringify({ ...state, marks }), { encoding: 'utf8', flag: 'wx' })
  } catch (error) {
    try { fs.writeSync(2, 'envelope marks write failed: ' + String(error?.message || error) + '\n') } catch {}
  }
})

globalThis.__envelopeMark('trials.import.start')
try {
  await import(trialsUrl)
  globalThis.__envelopeMark('trials.import.resolved')
} catch (error) {
  state.importError = String(error?.stack || error)
  throw error
} finally {
  hooks.deregister()
}
