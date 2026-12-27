// Offline, normal-case comparator, not a shipped BASE tool or an old native F+ feature.
// Only the reserved synthetic cards are accepted. No desktop provider is loaded here.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { register } from './program.mjs'

if (!process.env.PERF031_BASE) throw new Error('Set PERF031_BASE to the extracted 9ba84d8 archive')
const base = pathToFileURL(resolve(process.env.PERF031_BASE, 'fast-control') + '/')
const fingerprints = {
  'guard/policy.mjs': 'dda0630b7297c841658c88ed077aa92dbf428b59aa2d4ef5a04aa2636c05c8a1',
  'forms/safety.mjs': '056d710f2b8e394ec5722d2bda9e86b5e44e96179b70e189c802231ac799d716',
  'model-route/index.mjs': '229c139453711823eb2158f860d80e85f52c16be4795f8ad682467dc2c17d27c',
  'model-route/subscription.mjs': 'f19567dc307b867dee5b6414f5cfeded3350efb8934fc5ce7eb8b1be6ae3a7e8',
}
for (const [file, digest] of Object.entries(fingerprints)) {
  if (createHash('sha256').update(readFileSync(new URL(file, base))).digest('hex') !== digest) {
    throw new Error(`Wrong 9ba84d8 snapshot: ${file}`)
  }
}
const { readNodeValue } = await import(new URL('guard/policy.mjs', base))
const { safeFormContext, proposedIndex } = await import(new URL('forms/safety.mjs', base))
const { createModelRouteManager } = await import(new URL('model-route/index.mjs', base))

export function createBaseManager(root, subscription) {
  return createModelRouteManager(root, { bindAgent: true, subscription })
}

export function installSteps(ctx, bridge, bindCua, manager) {
  return register(ctx, bridge, bindCua, manager, { readNodeValue, safeFormContext, proposedIndex })
}
