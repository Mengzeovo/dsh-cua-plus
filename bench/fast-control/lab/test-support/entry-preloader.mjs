// Test-only module loader preloader. Intercepts fs for the hardcoded lab .vmx path and redirects
// verify.mjs's runtime.mjs / plus.mjs / child_process to offline stubs. Never used by production entry.
import { registerHooks } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const stubDir = process.env.OFFLINE_STUB_DIR
if (!stubDir) throw new Error('OFFLINE_STUB_DIR is required for the offline entry preloader')
const urls = {
  fs: pathToFileURL(join(stubDir, 'offline-fs-wrap.mjs')).href,
  runtime: pathToFileURL(join(stubDir, 'offline-runtime-stub.mjs')).href,
  plus: pathToFileURL(join(stubDir, 'offline-plus-stub.mjs')).href,
  cp: pathToFileURL(join(stubDir, 'offline-cp-stub.mjs')).href,
}
const passthroughParents = new Set(Object.values(urls))

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'node:fs' || specifier === 'fs') {
      if (passthroughParents.has(context.parentURL)) return nextResolve(specifier, context)
      return { url: urls.fs, shortCircuit: true }
    }
    if (specifier === 'node:child_process' || specifier === 'child_process') {
      return { url: urls.cp, shortCircuit: true }
    }
    if (context.parentURL?.endsWith('/verify.mjs') && specifier === './runtime.mjs') {
      return { url: urls.runtime, shortCircuit: true }
    }
    if (context.parentURL?.endsWith('/verify.mjs') && specifier === './plus.mjs') {
      return { url: urls.plus, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})
