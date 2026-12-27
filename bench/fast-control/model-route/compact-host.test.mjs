import test from 'node:test'
import assert from 'node:assert/strict'
import { openReplay, field, confirm } from './kimi-replay.mjs'

function granted(t, options) {
  const probe = openReplay(options)
  t.after(() => { probe.close(); assert.equal(probe.fallback(), 0) })
  const { manager, task } = probe
  const auth = manager.authorizeTask(task)
  assert.equal(auth.ok, true, auth.code)
  return { ...probe, session: manager.startTask({ ...task, grant: auth.grant }) }
}

test('only explicit host opt-in compacts locked Kimi Low messages and audits the sent bytes', async t => {
  const { session, posts } = granted(t, { compactContext: true })
  assert.equal((await session.judge(field)).proposal?.candidateIndex, 0)
  assert.equal((await session.judge(confirm)).proposal?.candidateIndex, 1)
  assert.equal(posts.length, 2)
  assert.ok(!Object.hasOwn(posts[0].payload, 'priorDecisions'))
  assert.deepEqual(posts[1].payload.priorDecisions, [['编号', 'choose:0']])
  const audit = session.audit()
  assert.deepEqual(audit.map(a => a.inputBytes), posts.map(p => Buffer.byteLength(p.message.messages.at(-1).content)))
  assert.deepEqual(audit.map(a => a.dedicatedRequests), [1, 1])
  assert.deepEqual(posts.map(p => p.message.reasoning_effort), ['low', 'low'])
})

test('compaction cannot admit a request over the original 4096-byte grant', async t => {
  const { session, posts } = granted(t, { compactContext: true })
  // Original payload 4100–4112 B for a 1–13 digit task nonce; compact alone would fit.
  const input = { subgoal: '号'.repeat(1331), candidates: [{ role: 'Edit', label: '文号' }] }
  assert.equal((await session.judge(input)).code, 'INPUT_TOO_LARGE')
  assert.equal(posts.length, 0)
  assert.equal(session.isAuthorized(), false)
})

test('a task cannot enable compact mode; legacy consumers keep empty history and named choices', async t => {
  for (const compactContext of [undefined, false, 'true']) {
    const { session, posts } = granted(t, { compactContext })
    await session.judge({ ...field, compactContext: true })
    await session.judge(confirm)
    assert.deepEqual(posts[0].payload.priorDecisions, [])
    assert.deepEqual(posts[1].payload.priorDecisions, [{ subgoal: '编号', choice: 'choose:0' }])
    assert.equal(posts[0].payload.compactContext, undefined)
  }
})

test('no third POST, reused permission or route switch after two decisions', async t => {
  const { manager, task, session, posts } = granted(t, { compactContext: true })
  assert.equal(manager.authorizeTask(task).code, 'PERMISSION_ALREADY_USED')
  assert.equal((await session.judge(field)).code, 'OK')
  assert.equal((await session.judge(confirm)).code, 'OK')
  assert.equal((await session.judge(field)).code, 'CALL_QUOTA_EXCEEDED')
  assert.equal(posts.length, 2)
  assert.ok(posts.every(p => p.url === 'https://api.kimi.com/coding/v1/chat/completions'))
  assert.deepEqual(session.audit().map(a => a.dedicatedRequests), [1, 1, 0])
  assert.equal(session.status().dedicatedRequests, 2)
})

test('cancelling during the second POST discards the late choice and prevents any resend', async t => {
  const { session, posts } = granted(t, { compactContext: true, respond({ posts, controller, payload }) {
    if (posts.length === 2) controller.abort()
    return { action: 'choose', candidateId: payload.candidates[posts.length - 1].candidateId }
  } })
  assert.equal((await session.judge(field)).code, 'OK')
  const cancelled = await session.judge(confirm)
  assert.equal(cancelled.code, 'TASK_CANCELLED')
  assert.equal(cancelled.proposal, undefined)
  assert.equal(posts[1].signal.aborted, true)
  assert.equal((await session.judge(confirm)).code, 'TASK_CANCELLED')
  assert.equal(posts.length, 2)
  assert.deepEqual(session.audit().map(a => a.dedicatedRequests), [1, 1, 0])
  assert.equal(session.audit()[1].lateResultDiscarded, true)
})

test('compact mode grants no approval, extra effort or permission after revocation', async t => {
  const denied = openReplay({ compactContext: true, approved: false, admitted04: true })
  t.after(denied.close)
  assert.equal(denied.manager.authorizeTask(denied.task).code, 'TASK_NOT_AUTHORIZED')
  assert.equal(denied.posts.length, 0)
  assert.equal(denied.fallback(), 0)
  const { manager, task, session, posts } = granted(t, { compactContext: true, respond({ approval, payload }) {
    approval.approved = false
    return { action: 'choose', candidateId: payload.candidates[0].candidateId }
  } })
  assert.equal(manager.authorizeTask({ ...task, route: { ...task.route, reasoningEffort: 'high' } }).code, 'ROUTE_NOT_ALLOWED')
  assert.equal((await session.judge(field)).proposal, undefined)
  assert.equal((await session.judge(confirm)).code, 'GRANT_REVOKED')
  assert.equal(posts.length, 1)
})

test('compact memory is sanitized, not permission to reuse a previous candidate', async t => {
  const { session, posts } = granted(t, { compactContext: true, respond: ({ posts }) => ({
    action: 'choose', candidateId: posts[0].payload.candidates[0].candidateId,
  }) })
  assert.equal((await session.judge({ ...field, subgoal: '编号 屏蔽 test@offline.invalid' })).code, 'OK')
  assert.equal((await session.judge(confirm)).code, 'CANDIDATE_OUT_OF_RANGE')
  assert.equal(posts.length, 2)
  assert.doesNotMatch(JSON.stringify([posts.map(p => p.body), session.audit()]), /test@offline/)
  assert.deepEqual(posts[1].payload.priorDecisions, [['编号 屏蔽 [已脱敏邮箱]', 'choose:0']])
  assert.equal(session.isAuthorized(), false)
})
