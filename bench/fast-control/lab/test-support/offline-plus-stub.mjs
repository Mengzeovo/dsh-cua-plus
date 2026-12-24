// Offline stand-in for plus.mjs build during host orchestration tests; never used by verify.mjs production runs.
export const backendRevision = '7cc40ad1df02a3c6305cb5eb20ca5eb8759b9fb9'
export const payload = []
const h = c => c.repeat(64)
export function measureTools() { return {} }
export function buildPlus({ driverRevision, source }) {
  const backendRevision = source === 'clean-head' ? driverRevision : source
  return {
    backendRevision, driverRevision, inputs: { 'package.json': h('9') },
    files: { 'lib/windows.js': h('8') },
    exe: h('7'), js: h('8'), patch: h('6'),
  }
}
