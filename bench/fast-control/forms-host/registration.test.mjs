import assert from 'node:assert/strict'
import test from 'node:test'
import { installFastForm } from '../../../fast-control/forms/plugin.mjs'

function registration() {
  let form
  const ctx = { tools: { register(tool) { form = tool } }, effect() {} }
  installFastForm(ctx, {}, () => assert.fail('Unexpected dispatch'))
  return form
}

test('cua_fast_form advertises exactly two optional, strictly typed extra fields without changing single-field requirements', () => {
  const form = registration()
  assert.equal(form.name, 'cua_fast_form')
  const { properties, required } = form.parameters
  assert.deepEqual(required, ['enabled', 'taskId', 'appHandle', 'windowId', 'field', 'value', 'confirm', 'receipt', 'timeoutMs'])
  const extra = properties.extraFields
  assert.equal(extra?.type, 'array')
  assert.deepEqual([extra.minItems, extra.maxItems], [2, 2])
  assert.equal(extra.items.type, 'object')
  assert.equal(extra.items.additionalProperties, false)
  assert.deepEqual(extra.items.required, ['field', 'value'])
  assert.deepEqual(extra.items.properties, { field: { type: 'string' }, value: { type: 'string' } })
})

test('missing agent reports no operations, no decisions and no confirmation', async () => {
  const result = await registration().execute({}, { signal: new AbortController().signal })
  assert.equal(result.reason, 'AGENT_UNAVAILABLE')
  assert.deepEqual([result.writes, result.observations, result.modelCalls, result.verifiedSteps], [0, 0, 0, 0])
  assert.equal(result.confirmation, 'not-started')
  assert.deepEqual(result.decisions, [])
})
