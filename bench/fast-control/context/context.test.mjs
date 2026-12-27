import test from 'node:test'
import assert from 'node:assert/strict'
import { captureJudgments, field, confirm, documentChoice } from './wire.mjs'
import { compactPayload } from '../../../fast-control/context/index.mjs'

test('首次字段判断不传空记忆，原样保留子目标与带编号的两个候选', async () => {
  const [{ wire }] = await captureJudgments([field])
  const payload = JSON.parse(wire)
  const text = compactPayload(payload)
  assert.ok(Buffer.byteLength(text) < Buffer.byteLength(wire), `UTF-8: ${Buffer.byteLength(wire)} → ${Buffer.byteLength(text)}`)
  assert.deepEqual(JSON.parse(text), { subgoal: '编号', candidates: payload.candidates })
})

test('连续判断保留前一子目标与选择，但不带上轮候选或编号', async () => {
  const [, { wire }] = await captureJudgments([field, confirm])
  const payload = JSON.parse(wire)
  const text = compactPayload(payload)
  assert.ok(Buffer.byteLength(text) < Buffer.byteLength(wire), `UTF-8: ${Buffer.byteLength(wire)} → ${Buffer.byteLength(text)}`)
  assert.deepEqual(JSON.parse(text), { subgoal: '确认', priorDecisions: [['编号', 'choose:0']], candidates: payload.candidates })
  assert.equal(JSON.stringify(payload), wire, '不能修改会话原本的记忆对象')
})

test('相似文号、月份、版本、状态和正文/附件的差异可辨，下一轮仍能还原本轮判断', async () => {
  const [first, next] = await captureJudgments([documentChoice, confirm])
  const original = JSON.parse(first.wire)
  const docs = JSON.parse(compactPayload(original))
  const { subgoal, candidates } = documentChoice.input
  assert.equal(docs.subgoal, subgoal)
  assert.deepEqual(docs.candidates.map(({ candidateId, ...details }) => details), candidates)
  const ids = original.candidates.map(c => c.candidateId)
  assert.equal(new Set(ids).size, candidates.length)
  assert.deepEqual(docs.candidates.map(c => c.candidateId), ids)
  const matches = docs.candidates.filter(c => c.label === 'A-031｜2026年12月｜v1.10 正文' && c.state === '已发布')
  assert.deepEqual(matches.map(c => c.candidateId), [ids[4]])
  const second = JSON.parse(compactPayload(JSON.parse(next.wire)))
  assert.deepEqual(second.priorDecisions, [[subgoal, 'choose:4']])
})
