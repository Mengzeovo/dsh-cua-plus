import { registerHooks } from 'node:module'
import { existsSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, resolve } from 'node:path'
import assert from 'node:assert/strict'
// Resolve the plugin's external dependencies against the supplied Desktop CLI, not mocks.
const parentURL = pathToFileURL(resolve(process.env.DSH_INSTALL_DIR, 'package.json')).href
registerHooks({ resolve(id, context, next) {
  return next(id, id.startsWith('@deepseek-ai/') || id === 'zod' ? { ...context, parentURL } : context)
} })
console.log(process.versions.electron, process.version, Object.keys(await import('@deepseek-ai/dsh-cua/native-build')))
const plugin = await import(pathToFileURL(resolve(process.argv[2], 'lib/windows.js')).href)
console.log(Object.keys(plugin))
assert.equal(typeof plugin.apply, 'function')
const config = plugin.Config({ agentPreset: 'ptc', screenshotTarget: { longEdge: 2048, maxBytes: 2097152 } })
assert.equal(config.compactFormContext, false)
// Fail before process startup, without opening a device or requiring a live Cordis context.
await assert.rejects(plugin.apply({}, { ...config, helperPath: 'relative.exe' }), /helperPath must be absolute/)
console.log('Config and invalid helperPath guard OK')

// Desktop 0.4 ships the preview executable in its disabled Windows provider, not Plus.
// Stop at service publication: do not construct a Windows runtime, start a helper or touch the desktop.
if (process.platform === 'win32' && process.arch === 'x64') {
  const windows = fileURLToPath(import.meta.resolve('@deepseek-ai/dsh-cua-windows/package.json'))
  const expected = resolve(dirname(windows), 'native/bin/win-x64/dsh-app-cast-helper.exe')
    .replace(/([\\/])app\.asar(?=[\\/])/u, '$1app.asar.unpacked')
  assert.ok(existsSync(expected), 'run against the full Desktop 0.4 installation')
  assert.equal(plugin.Config({ simulateUserInput: true }).simulateUserInput, true)
  const stop = new Error('stop before connecting')
  let published
  const ctx = new Proxy({
    provide(key, value) { published = [key, value]; throw stop },
  }, { get(target, key) {
    if (key !== 'provide') throw stop
    return target.provide
  } })
  await assert.rejects(plugin.apply(ctx, { ...config, helperPath: resolve(process.argv[2], 'unused.exe') }),
    error => error === stop)
  assert.deepEqual(published, ['cuaAppCastHelperPath', expected])
  console.log('Desktop preview helper resolved; no helper launched:', expected)
}
