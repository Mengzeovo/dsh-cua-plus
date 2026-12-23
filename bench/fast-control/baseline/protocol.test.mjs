import test from 'node:test'
import assert from 'node:assert/strict'
import { makeTaskCard, taskTemplates, SCENARIOS } from './tasks.mjs'
import { BASELINE_ENV, createProtocol, sealProtocol, verifyProtocol, canonicalJson } from './protocol.mjs'

const model = { provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'low' }
const costCap = { maxTotalTokens: 200000, maxCostAmount: 50, currency: 'CNY', approvedBudget: false }

const dContext = token => ({
  roundToken: token,
  docNumbers: [`DOC-${token}-1`, `DOC-${token}-2`, `DOC-${token}-3`],
  downloadDir: `C:/Temp/${token}/downloads`,
  expectedDocs: [1, 2, 3].map(i => ({ docNo: `DOC-${token}-${i}`, sha256: String(i).repeat(64), size: 100 + i, pageUrl: `http://127.0.0.1:9000/doc/${i}?token=${token}` })),
  pageUrls: [1, 2, 3].map(i => `http://127.0.0.1:9000/doc/${i}?token=${token}`),
  indexUrl: `http://127.0.0.1:9000/?token=${token}`,
})

test('F/D0/D1 固定任务卡带本轮唯一标记、完整目标与独立期望值，不限制旧版步进', () => {
  assert.deepEqual(SCENARIOS, ['F', 'D0', 'D1'])
  const f = makeTaskCard('F', { roundToken: 'r-aaa111', windowTitle: 'dsh-cua forms a1b2c3' })
  assert.equal(f.kind, 'F')
  assert.equal(f.provenanceHint, undefined)
  assert.match(f.prompt, /r-aaa111/)
  assert.ok(f.prompt.includes('dsh-cua forms a1b2c3'))
  assert.ok(f.expected.fields.text1.includes('r-aaa111'), 'F 期望值含本轮唯一标记')
  assert.equal(f.expected.clickCount, 1)
  assert.equal(f.expected.buttonField, 'button1')
  assert.ok(!/每次只.*一步|每步都要.*模型/.test(f.prompt), '不得人为限制旧版为一步一次模型')

  const d0 = makeTaskCard('D0', dContext('r-bbb222'))
  const d1 = makeTaskCard('D1', dContext('r-bbb222'))
  for (const c of [d0, d1]) {
    assert.equal(c.expected.docs.length, 3)
    assert.equal(c.expected.count, 3)
    assert.ok(c.prompt.includes(c.expected.docs[0].docNo))
    assert.ok(c.prompt.includes(c.downloadDir))
  }
  for (const u of d0.pageUrls) assert.ok(d0.prompt.includes(u), 'D0 给出已知路径完整 URL')
  assert.ok(d0.prompt.includes('下载 PDF'))
  assert.ok(!d1.prompt.includes(dContext('r-bbb222').pageUrls[0]), 'D1 不直接给出答案下载页 URL，需语义判断')
  assert.ok(d1.prompt.includes(dContext('r-bbb222').indexUrl))

  const f2 = makeTaskCard('F', { roundToken: 'r-ccc333', windowTitle: 'dsh-cua forms d4e5f6' })
  assert.notEqual(f.expected.fields.text1, f2.expected.fields.text1)
  assert.equal(f.templateSha256, f2.templateSha256, '模板哈希与轮次标记无关')
  assert.notEqual(f.cardSha256, f2.cardSha256)
  assert.throws(() => makeTaskCard('X', { roundToken: 'r-x' }), /未知场景/)
  assert.throws(() => makeTaskCard('F', { roundToken: '' }), /roundToken/)
})

test('任务模板为纯 JSON 且三类齐全，哈希稳定', () => {
  const t = taskTemplates()
  assert.deepEqual(Object.keys(t).sort(), ['D0', 'D1', 'F'])
  assert.equal(canonicalJson(t), canonicalJson(taskTemplates()))
})

test('预登记固定 DSH rc.4 与 Plus v0.2.2 提交、配对顺序、分母、成本上限与复跑规则', () => {
  assert.equal(BASELINE_ENV.dshVersion, '0.3.0-rc.4')
  assert.equal(BASELINE_ENV.plusCommit, 'e417c971cffff76ce776121b6bb4977cb0375591')
  const p = createProtocol({ model, costCap, pairsPerScenario: 2 })
  assert.equal(p.protocolVersion, 1)
  assert.equal(p.targets.advisory, true)
  assert.equal(p.candidateCommit, null)
  assert.equal(p.slots.length, 6)
  assert.deepEqual(p.slots.map(s => s.scenario), ['F', 'D0', 'D1', 'F', 'D0', 'D1'])
  assert.ok(p.slots.every(s => s.side === 'baseline'))
  assert.match(p.preregistration.rerunRule, /09.*同期对照/)
  assert.match(p.preregistration.denominatorRule, /失败.*不/)
  assert.equal(p.preregistration.costCap.maxTotalTokens, 200000)

  // 双侧预登记按对交替先后（AB / BA），样本量覆盖所有场景
  const both = createProtocol({ model, costCap, pairsPerScenario: 30, candidateCommit: 'a'.repeat(40) })
  assert.equal(both.slots.length, 180)
  for (let s = 0; s < 3; s++) {
    const firstPair = both.slots.filter(x => x.scenario === SCENARIOS[s] && x.round === 1).map(x => x.side)
    const secondPair = both.slots.filter(x => x.scenario === SCENARIOS[s] && x.round === 2).map(x => x.side)
    assert.notDeepEqual(firstPair, secondPair)
    assert.deepEqual([...firstPair].sort(), ['baseline', 'candidate'])
  }
  assert.throws(() => createProtocol({ model, costCap, candidateCommit: BASELINE_ENV.plusCommit }), /不能与旧版相同/)
  assert.throws(() => createProtocol({ model, costCap: { maxTotalTokens: 0 } }), /成本上限|costCap/)
  assert.throws(() => createProtocol({ model: { provider: '', model: 'm' }, costCap }), /model/)
})

test('封存哈希防篡改，canonicalJson 键排序稳定', () => {
  assert.equal(canonicalJson({ b: 1, a: { d: 2, c: 3 } }), '{"a":{"c":3,"d":2},"b":1}')
  const p = createProtocol({ model, costCap, pairsPerScenario: 1 })
  const sealed = sealProtocol(p)
  assert.equal(verifyProtocol(sealed), true)
  for (const mutate of [
    s => { s.model.model = 'other-model' },
    s => { s.taskTemplates.F.templateSha256 = '0'.repeat(64) },
    s => { s.slots.reverse() },
    s => { s.preregistration.costCap.maxTotalTokens = 99999999 },
    s => { s.seal.sha256 = '0'.repeat(64) },
  ]) {
    const copy = structuredClone(sealed)
    mutate(copy)
    assert.throws(() => verifyProtocol(copy), /封存哈希不匹配/)
  }
})
