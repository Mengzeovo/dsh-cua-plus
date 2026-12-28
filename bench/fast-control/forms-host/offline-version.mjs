// Only for synthetic receivers. Never use this list to admit a VM or a live model run.
import assert from 'node:assert/strict'

export const offlineVersions = ['0.3.0-rc.4', '0.4.0-rc.1']

export function offlineVersion(requireHost) {
  const cli = requireHost('./package.json')
  assert.equal(cli.name, '@deepseek-ai/dsh')
  assert.ok(offlineVersions.includes(cli.version), 'Unexpected offline DSH build: ' + cli.version)
  for (const name of ['dsh-tools', 'dsh-ptc-runtime-node', 'dsh-cua', 'dsh-llm']) {
    const manifest = requireHost('../' + name + '/package.json')
    assert.equal(manifest.name, '@deepseek-ai/' + name)
    assert.equal(manifest.version, cli.version, 'Mixed offline DSH: ' + name)
  }
  return cli.version
}
