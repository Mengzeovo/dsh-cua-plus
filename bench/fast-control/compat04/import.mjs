import { registerHooks } from 'node:module'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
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
