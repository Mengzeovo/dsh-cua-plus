import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openPilotLedger } from '../../../../fast-control/model-route/pilot/ledger.mjs'
import { PILOT_LIMITS, PILOT_PERMIT_ID, PILOT_ROUTE_KEYS, resolveRouteTarget } from '../../../../fast-control/model-route/pilot/plan.mjs'
import { runPilotSequence } from '../../../../fast-control/model-route/pilot/pilot.mjs'

function tempDir(t) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pilot-seq-test-'))
  t.after(() => { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} })
  return d
}
function openLedger(dir) {
  return openPilotLedger({ ledgerDir: dir, permitId: PILOT_PERMIT_ID, routeKeys: [...PILOT_ROUTE_KEYS], maxPerRoute: PILOT_LIMITS.maxPerRoute, maxTotalCalls: PILOT_LIMITS.maxTotalCalls })
}
function fakeService(behavior = () => ({ outcome: 'proposal', code: 'OK', durationMs: 5, dedicatedRequests: 1, usage: { inputTokens: 10, outputTokens: 4 }, proposal: { kind: 'choose', candidateIndex: 0 } })) {
  const sessions = []
  return {
    sessions,
    startTask({ taskId, mainRoute, grant }) {
      const s = {
        taskId, mainRoute, grant, calls: [], closed: false,
        async judge(input) {
          const idx = s.calls.length
          s.calls.push(input)
          return behavior(s, idx, input)
        },
        close() { s.closed = true },
      }
      sessions.push(s)
      return s
    },
  }
}

test('S1 同任务两次判断复用同一 session，第三次换新 session；持久账本防重放不重发', async (t) => {
  const dir = tempDir(t)
  const ledger = openLedger(dir)
  const service = fakeService()
  const target = resolveRouteTarget('huoshan/deepseek-v4.1-flash-1214')
  const r = await runPilotSequence({ service, ledger, target, mainRoute: { provider: 'main-x', model: 'm-x' } })
  assert.equal(r.steps.length, 3)
  assert.equal(service.sessions.length, 2)
  assert.equal(service.sessions[0].calls.length, 2, '同一 session 两次判断')
  assert.equal(service.sessions[1].calls.length, 1, '新任务 session 一次判断')
  assert.ok(service.sessions.every((s) => s.closed))
  assert.ok(service.sessions[0].calls[0].candidates[0].label !== service.sessions[1].calls[0].candidates[0].label || service.sessions[0].calls[0].subgoal !== service.sessions[1].calls[0].subgoal)
  assert.equal(ledger.routeCounts()[target.routeKey], 3)
  ledger.close()

  const l2 = openLedger(dir)
  const service2 = fakeService()
  const r2 = await runPilotSequence({ service: service2, ledger: l2, target: resolveRouteTarget(target.routeKey, { product: 'agent-plan' }), mainRoute: { provider: 'main-x', model: 'm-x' } })
  assert.equal(r2.steps.length, 0, '切 agent-plan 也不能重发已用槽位')
  assert.equal(r2.stopReason, 'ROUTE_ALREADY_ATTEMPTED_NO_RESUME')
  assert.equal(r2.skippedSlots.length, 3)
  assert.equal(service2.sessions.length, 0, '无可执行槽位时不创建模型会话')
  assert.equal(l2.routeCounts()[target.routeKey], 3)
  l2.close()
})

test('S2 失败保留名额，且重开进程绝不自动补跑后续槽位（不冒充完整连续两连判）', async (t) => {
  const dir = tempDir(t)
  const ledger = openLedger(dir)
  const service = fakeService((s, idx) => idx === 0
    ? { outcome: 'failed', code: 'MODEL_PROVIDER_ERROR', durationMs: 12, dedicatedRequests: 1, usage: null }
    : { outcome: 'proposal', code: 'OK', durationMs: 5, dedicatedRequests: 1, proposal: { kind: 'choose', candidateIndex: 0 } })
  const target = resolveRouteTarget('kimi-coding/k3.2-flash')
  const r = await runPilotSequence({ service, ledger, target, mainRoute: { provider: 'main-x', model: 'm-x' } })
  assert.equal(r.steps.length, 1)
  assert.equal(r.steps[0].outcome, 'failed')
  assert.equal(r.stopReason, 'STEP_NOT_PROPOSAL')
  assert.equal(ledger.routeCounts()[target.routeKey], 1, '失败已占 1 次')
  assert.equal(ledger.getStep(r.steps[0].stepId).possiblyDispatched, true)

  const service2 = fakeService(() => ({ outcome: 'proposal', code: 'OK', durationMs: 2, dedicatedRequests: 1, proposal: { kind: 'choose', candidateIndex: 0 } }))
  const r2 = await runPilotSequence({ service: service2, ledger, target, mainRoute: { provider: 'main-x', model: 'm-x' } })
  assert.equal(r2.steps.length, 0, '已有失败槽位的路线不得重开补跑槽位 1/2')
  assert.equal(r2.stopReason, 'ROUTE_ALREADY_ATTEMPTED_NO_RESUME')
  assert.equal(service2.sessions.length, 0)
  assert.equal(ledger.routeCounts()[target.routeKey], 1, '名额保持 1 不补发')
  ledger.close()
})

test('S5 首槽成功但第二槽撤销/失败后立即停止；后续重开不补第三槽也不凑成两连成功', async (t) => {
  const dir = tempDir(t)
  const ledger = openLedger(dir)
  const target = resolveRouteTarget('huoshan/deepseek-v4.1-flash-1214')
  const service = fakeService((s, idx) => idx === 0
    ? { outcome: 'proposal', code: 'OK', durationMs: 4, dedicatedRequests: 1, proposal: { kind: 'choose', candidateIndex: 0 } }
    : { outcome: 'refused', code: 'HOST_POLICY_DISABLED', durationMs: 1, dedicatedRequests: 0 })
  const r1 = await runPilotSequence({ service, ledger, target, mainRoute: { provider: 'main-x', model: 'm-x' } })
  assert.equal(r1.steps.length, 2)
  assert.equal(r1.routeCountAfter, 2, '槽 0、1 已占名额')
  const service2 = fakeService()
  const r2 = await runPilotSequence({ service: service2, ledger, target, mainRoute: { provider: 'main-x', model: 'm-x' } })
  assert.equal(r2.steps.length, 0)
  assert.equal(service2.sessions.length, 0)
  assert.equal(ledger.routeCounts()[target.routeKey], 2)
  ledger.close()
})

test('S3 预留先于派发：judge 抛异常也结算为失败并保留名额；硬顶时零派发', async (t) => {
  const dir = tempDir(t)
  const ledger = openLedger(dir)
  const throwingService = { sessions: [], startTask() { return { async judge() { throw new Error('boom with secret-should-not-leak') }, close() {} } } }
  const target = resolveRouteTarget('huoshan/deepseek-v4.1-flash-1214')
  const r = await runPilotSequence({ service: throwingService, ledger, target, mainRoute: { provider: 'main-x', model: 'm-x' } })
  assert.equal(r.steps[0].outcome, 'failed')
  assert.equal(JSON.stringify(r).includes('secret-should-not-leak'), false, '异常正文不进入摘要或账本')
  assert.equal(ledger.routeCounts()[target.routeKey], 1)
  assert.equal(ledger.getStep(r.steps[0].stepId).state, 'settled')
  ledger.close()

  const l2 = openLedger(dir)
  l2.halt('TEST_HALT', Date.now())
  const s2 = fakeService()
  const r2 = await runPilotSequence({ service: s2, ledger: l2, target, mainRoute: { provider: 'main-x', model: 'm-x' } })
  assert.equal(r2.steps.length, 0)
  assert.equal(s2.sessions.length, 0)
  l2.close()
})

test('S4 策略预检拦截不消耗槽位但写持久 skip 记录，且零调用', async (t) => {
  const dir = tempDir(t)
  const ledger = openLedger(dir)
  const service = fakeService()
  const target = resolveRouteTarget('kimi-coding/k3.2-flash')
  const r = await runPilotSequence({ service, ledger, target, mainRoute: { provider: 'main-x', model: 'm-x' }, preflightStep: () => 'HOST_POLICY_DISABLED' })
  assert.equal(r.steps.length, 0)
  assert.equal(r.stopReason, 'HOST_POLICY_DISABLED')
  assert.equal(ledger.routeCounts()[target.routeKey], 0)
  assert.equal(ledger.skips().length, 1)
  assert.equal(service.sessions.length, 0)
  ledger.close()
})
