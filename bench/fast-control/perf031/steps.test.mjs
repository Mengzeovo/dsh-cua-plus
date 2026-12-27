import test from 'node:test'
import assert from 'node:assert/strict'
import { readNodeValue } from '../../../fast-control/guard/policy.mjs'
import { safeFormContext, proposedIndex } from '../../../fast-control/forms/safety.mjs'
import { register } from './program.mjs'
import { snapshot } from '../forms/receipt.mjs'

async function run({ branches = 0, stale = false } = {}) {
  const agent = {}, target = { appHandle: 'app-X', windowId: '123' }
  const lease = { ...target, guardId: 'test', active: true, stopped: false, baselineForegroundRoot: 99 }
  const methods = [], requests = [], fields = new Map([[branches ? '文号' : '编号', ''], ['备注', ''], ['标题', '']])
  if (branches) fields.set('名称', '')
  const buttons = branches === 2 ? ['Verify', 'Confirm'] : ['确认']
  const id = `031abcde-${branches}-m-01-b`
  const receipt = `OK-R031-${id}`
  let tool, view = 0, confirmed, starts = 0
  const ctx = { agents: { get: () => agent }, tools: { register(t) { tool = t } } }
  const bridge = { arm: async () => lease, status: async () => snapshot(lease, methods), disarm: async () => ({ ...lease, active: false }) }
  const bind = () => async (method, params) => {
    if (method === 'getState') {
      const tree = ['- [1] Window "trial"',
        ...Array.from(fields, ([key, value], i) => `- [2/${i}] Edit valueWritable=true "${key}" = "${value}"`),
        ...buttons.map((button, i) => `- [3/${i}] Button "${button}"`),
        `- [4] Text "${confirmed ? receipt : 'ready'}"`].join('\n')
      return { ...target, tree, snapshotId: `s${++view}`, truncated: false, hasUnreadableElements: false,
        windows: [{ windowId: target.windowId, title: 'trial', isOnScreen: true }] }
    }
    assert.equal(params.snapshotId, `fast:test:s${view}`)
    methods.push(method)
    const index = Number(params.elementId.split('/')[1])
    if (method === 'setValue') fields.set([...fields.keys()][index], params.value)
    if (stale && methods.length === 2) fields.set('编号', 'drift')
    if (method === 'invoke') confirmed = buttons[index]
    return { dispatched: true, foregroundChanged: false }
  }
  const manager = { authorizeTask: () => ({ ok: true }), startTask() {
    starts++
    return { isAuthorized: () => true, close() {}, audit: () => requests.map(() => ({ dedicatedRequests: 1 })),
      async judge(input) {
        requests.push(input.subgoal)
        return { outcome: 'proposal', proposal: { kind: 'choose', candidateIndex: requests.length - 1 } }
      } }
  } }
  register(ctx, bridge, bind, manager, { readNodeValue, safeFormContext, proposedIndex })
  assert.equal(tool.name, 'cua_perf_steps')
  const result = await tool.execute({ enabled: true, taskId: `trial-${id}`, ...target, field: '编号', value: `R031-${id}`,
    extraFields: [{ field: '备注', value: `N031-${id}` }, { field: '标题', value: `T031-${id}` }], confirm: '确认', receipt, timeoutMs: 2000,
    ...(branches && { fieldChoices: ['文号', '名称'], route: 'kimi-coding/k3.2-flash' }),
    ...(branches === 2 && { confirmChoices: ['Verify', 'Confirm'] }),
  }, { agent, signal: new AbortController().signal })
  return { methods, result, requests, starts, confirmed, fields: Object.fromEntries(fields) }
}

test('offline steps use fresh public actions and independently yield three values and one confirmation', async () => {
  const row = await run()
  assert.deepEqual(row.methods, ['setValue', 'setValue', 'setValue', 'invoke'])
  assert.deepEqual(row.fields, { 编号: 'R031-031abcde-0-m-01-b', 备注: 'N031-031abcde-0-m-01-b', 标题: 'T031-031abcde-0-m-01-b' })
  assert.equal(row.confirmed, '确认')
  assert.equal(row.result.outcome, 'verified')
  assert.equal(row.starts, 0)
})
test('a changed prior value stops the step program before the next write, with no replay', async () => {
  const row = await run({ stale: true })
  assert.equal(row.result.reason, 'VALUE_MISMATCH')
  assert.equal(row.result.verifiedSteps, 1)
  assert.deepEqual(row.methods, ['setValue', 'setValue'])
  assert.equal(row.confirmed, undefined)
})

test('two decisions reuse one task, re-observe and write only the selected labels', async () => {
  const row = await run({ branches: 2 })
  assert.deepEqual(row.requests, ['编号', '确认'])
  assert.equal(row.starts, 1)
  assert.equal(row.result.observations, 8)
  assert.equal(row.result.modelCalls, 2)
  assert.equal(row.fields.文号, 'R031-031abcde-2-m-01-b')
  assert.equal(row.fields.名称, '')
  assert.equal(row.confirmed, 'Confirm')
  assert.equal(row.result.outcome, 'verified')
})
