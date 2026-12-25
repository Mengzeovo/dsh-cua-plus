// Offline stand-in for plus.mjs build during host orchestration tests; never used by verify.mjs production runs.
export const backendRevision = '7cc40ad1df02a3c6305cb5eb20ca5eb8759b9fb9'
export const payload = []
const h = c => c.repeat(64)
export function measureTools() { return {} }
export function buildPlus({ driverRevision, source }) {
  const backendRevision = source === 'clean-head' ? driverRevision : source
  return {
    backendRevision, driverRevision, inputs: { 'package.json': h('9'),
      ...Object.fromEntries(['ComUiaInterop', 'UiaElement', 'DesktopExecutor'].map(n => ['upstream/computer-use/cua-windows/native/entry/' + n + '.cs', h('a')])),
      'bench/fast-control/lab/FocusButton.cs': h('a'),
      'bench/fast-control/lab/ShellButton.cs': h('a'),
      'upstream/computer-use/cua-windows/native/protocol/BatchGuardAdmission.cs': h('b'),
      ...Object.fromEntries(['build-guard05', 'guard05-host', 'guard05-contract', 'guard05-vm'].map(n => ['bench/fast-control/lab/' + n + '.mjs', h('a')])) },
    files: { 'lib/windows.js': h('8'), 'native/bin/win-x64/dsh-cua-windows.exe': h('7'),
      'native/bin/win-x64/CuaProtocol.dll': h('5'), 'dev/cua-mcp.patch.yml': h('6') },
    exe: h('7'), js: h('8'), patch: h('6'),
  }
}
