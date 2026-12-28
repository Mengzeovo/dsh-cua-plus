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

// 0.4 no longer accepts per-call configuration. For the temporary-process control only,
// omit the state owner at the public runtime boundary. Keep bindings, policy and exit wait.
export function offlineProgram(provider, version, temporary) {
  if (version !== '0.4.0-rc.1' || !temporary) return provider
  return Object.create(provider, {
    retainsState: { value: false },
    resolve: { value: ({ stateOwner, ...request }) => provider.resolve(request) },
    run: { value: spec => provider.run(spec) },
  })
}
