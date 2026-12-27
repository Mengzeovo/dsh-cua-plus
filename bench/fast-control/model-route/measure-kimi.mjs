// One deterministic decision sequence per case, not a latency or model-quality sample.
import assert from 'node:assert/strict'
import { openReplay, field, confirm } from './kimi-replay.mjs'

const compactContext = process.argv.includes('--compact')

async function run(name, options, expected) {
  const probe = openReplay({ ...options, compactContext })
  try {
    const { manager, task, posts } = probe
    const auth = manager.authorizeTask(task)
    if (!expected.length) {
      assert.deepEqual(auth, { ok: false, code: 'TASK_NOT_AUTHORIZED' })
      assert.equal(posts.length, 0)
      assert.equal(probe.sessions(), 0)
      return { name, sessions: probe.sessions(), requests: posts.length, code: auth.code }
    }
    assert.equal(auth.ok, true)
    assert.equal(manager.authorizeTask(task).code, 'PERMISSION_ALREADY_USED')
    const session = manager.startTask({ ...task, grant: auth.grant })
    const results = []
    for (const input of [field, confirm].slice(0, expected.length)) {
      const { proposal } = await session.judge(input)
      results.push(proposal?.kind === 'choose' ? proposal.candidateIndex : proposal?.kind)
    }
    assert.deepEqual(results, expected)
    assert.deepEqual(posts[0].payload.priorDecisions, compactContext ? undefined : [])
    if (['handoff', 'stop'].includes(expected.at(-1))) {
      assert.equal(session.isAuthorized(), false)
      assert.equal((await session.judge(confirm)).code, 'GRANT_REVOKED')
    }
    if (posts.length === 2) {
      assert.deepEqual(posts[1].payload.priorDecisions, compactContext
        ? [['编号', 'choose:0']] : [{ subgoal: '编号', choice: 'choose:0' }])
      assert.notEqual(posts[0].payload.candidates[0].candidateId, posts[1].payload.candidates[0].candidateId)
    }
    const audit = session.audit()
    assert.equal(session.status().dedicatedRequests, expected.length)
    assert.equal(posts.length, expected.length)
    assert.deepEqual(audit.slice(0, posts.length).map(a => a.dedicatedRequests), posts.map(() => 1))
    const calls = posts.map(({ body, message, responseBytes }, i) => {
      const entry = audit[i]
      assert.equal(message.model, 'k3.2-flash')
      assert.equal(message.reasoning_effort, 'low')
      assert.equal(entry.inputBytes, Buffer.byteLength(message.messages.at(-1).content))
      return { payloadBytes: entry.inputBytes, bodyBytes: Buffer.byteLength(body), responseBytes,
        firstTextMs: entry.firstTextMs, durationMs: entry.durationMs }
    })
    assert.equal(probe.sessions(), 1)
    return { name, sessions: probe.sessions(), requests: posts.length, results, calls }
  } finally {
    probe.close()
    assert.equal(probe.fallback(), 0)
  }
}

const cases = [
  await run('not-approved', { approved: false, admitted04: true }, []),
  await run('one', { admitted04: false }, [0]),
  await run('two', {}, [0, 1]),
  await run('handoff', { respond: () => ({ action: 'handoff' }) }, ['handoff']),
  await run('stop', { respond: () => ({ action: 'stop' }) }, ['stop']),
]
console.log(JSON.stringify({ source: 'synthetic-locked-post', compactContext, realModelMs: null, cases }))
