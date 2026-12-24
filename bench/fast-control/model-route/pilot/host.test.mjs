import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const workerPath = path.join(here, 'offline-host-worker.mjs')
const DSH_ANCHOR = 'E:/DeepseekHarness/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh'
const ELECTRON_EXE = 'E:/DeepseekHarness/DeepSeek Harness.exe'

function runScenario(t, scenario) {
  if (!fs.existsSync(ELECTRON_EXE) || !fs.existsSync('E:/DeepseekHarness/resources/app.asar')) return t.skip('缺少本机 rc.4 Electron/ASAR 锚点')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pilot-host-test-'))
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} })
  const ledgerDir = path.join(dir, 'ledger')
  const child = spawnSync(ELECTRON_EXE, ['--expose-internals', workerPath, scenario], {
    encoding: 'utf8', timeout: 30000, windowsHide: true,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', PILOT_TEST_DSH_INSTALL: DSH_ANCHOR, PILOT_TEST_LEDGER_DIR: ledgerDir },
  })
  assert.equal(child.status, 0, `scenario ${scenario} 子进程失败:\n${child.stderr}\n${child.stdout}`)
  const line = child.stdout.split(/\r?\n/).find((l) => l.startsWith('PILOT_TEST_RESULT='))
  assert.ok(line, '缺少 PILOT_TEST_RESULT 输出: ' + child.stdout.slice(0, 500))
  const out = JSON.parse(line.slice('PILOT_TEST_RESULT='.length))
  assert.deepEqual(out.secretLeaks, { huoshanKey: false, kimiKey: false, envDecoys: false, providerErrorBody: false })
  return { out, ledgerDir }
}

test('H1 真实 rc.4 隔离宿主＋官方 PiAi 适配器：火山 Coding 同任务两次+新任务一次，URL 精确含 coding/v3，切 Agent Plan 不重放', (t) => {
  const { out } = runScenario(t, 'huoshan-three-steps')
  assert.equal(out.r1.steps.length, 3)
  assert.ok(out.r1.steps.every((s) => s.outcome === 'proposal' && s.httpAttempts === 1))
  assert.equal(out.r1.routeCountAfter, 3)
  assert.equal(out.records.length, 3)
  assert.equal(out.secondRunNewFetchCount, 0, '切 agent-plan 不能绕过同模型槽位防重放')
  assert.equal(out.r2.steps.length, 0)
  assert.equal(out.r2.stopReason, 'ROUTE_ALREADY_ATTEMPTED_NO_RESUME')
  assert.equal(out.r1.policySource, 'local-isolated:subagentModelSelection')
  assert.equal(out.r1.dailyHostPolicyInherited, false)
  assert.equal(out.r1.mainSessionInvariantEvidence, 'not-applicable-isolated-process')
  assert.deepEqual(out.r1.policyAllowedRoutes, [{ provider: 'huoshan', model: 'deepseek-v4.1-flash-1214' }])
  for (const r of out.records) {
    assert.equal(r.url, 'https://ark.cn-beijing.volces.com/api/coding/v3/chat/completions')
    assert.equal(r.model, 'deepseek-v4.1-flash-1214')
    assert.equal(r.reasoning_effort, 'low')
    assert.deepEqual(r.thinking, { type: 'enabled' })
    assert.equal(r.max_tokens, 512)
    assert.equal(r.hasTools, false)
    assert.equal(r.authOk, true)
    assert.equal(r.extraKeyHeaderCount, 0)
  }
  assert.deepEqual(out.records.map((r) => r.priorDecisionsCount), [0, 1, 0])
  assert.notEqual(out.records[0].candidateIds[0], out.records[2].candidateIds[0], '新任务候选命名空间不同')
  assert.equal(out.r1.desktopServicesPresent, false)
  assert.equal(out.r1.fetchStubbed, true)
  assert.equal(out.r1.realModelTested, false, '离线替身绝不能标 realModelTested 为真')
  assert.equal(out.r1.modelHitStatus, 'unknown', '离线替身不能声称真实模型命中')
  assert.ok(out.r1.steps.every((s) => s.verificationState === 'confirmed-response' && s.httpStatus === 200 && s.returnedModel === 'deepseek-v4.1-flash-1214' && s.requestConfigVerified === true))
})

test('H2 火山显式 Agent Plan 走独立 plan/v3 地址，不回退 coding 或普通按量地址', (t) => {
  const { out } = runScenario(t, 'huoshan-agent-plan')
  assert.equal(out.r1.steps.length, 3)
  assert.ok(out.records.every((r) => r.url === 'https://ark.cn-beijing.volces.com/api/plan/v3/chat/completions'))
})

test('H3 Kimi 精确走国内订阅 coding/v1 与 k3.2-flash Low 思考，账本文件无 Key 无环境凭据', (t) => {
  const { out, ledgerDir } = runScenario(t, 'kimi-three-steps')
  assert.equal(out.r1.steps.length, 3)
  assert.ok(out.records.every((r) => r.url === 'https://api.kimi.com/coding/v1/chat/completions' && r.model === 'k3.2-flash' && r.reasoning_effort === 'low' && r.max_tokens === 512 && !r.hasTools))
  assert.deepEqual(out.records.map((r) => r.priorDecisionsCount), [0, 1, 0])
  assert.ok(!out.ledgerRaw.includes('sk-pilot-test'))
  assert.ok(!out.ledgerRaw.includes('DECOY_'))
  const steps = out.r1.steps.map((s) => s.candidateIndex)
  assert.deepEqual(steps, [0, 0, 1])
  void ledgerDir
})

test('H4 HTTP 429 时零重试（底层仅 1 次请求），失败占名额且后续运行不重发该槽', (t) => {
  const { out } = runScenario(t, 'zero-retry-429')
  assert.equal(out.r1.steps.length, 1)
  assert.equal(out.r1.steps[0].outcome, 'failed')
  assert.equal(out.r1.steps[0].httpAttempts, 1, '一次 judge 底层只能发出 1 个 HTTP 请求，绝不重试')
  assert.equal(out.callsAfter429, 1)
  assert.equal(out.r1.routeCountAfter, 1)
  assert.equal(out.r2.steps.length, 0, '失败后重开零补跑')
  assert.equal(out.r2.stopReason, 'ROUTE_ALREADY_ATTEMPTED_NO_RESUME')
  assert.equal(out.totalFetchCalls, 1, '第二次运行零新增 HTTP 请求')
  assert.equal(out.r2.routeCountAfter, 1)
})

test('H5 真实宿主 subagentModelSelection 策略交集：中途关闭策略立即停发且不预留下一槽', (t) => {
  const mid = runScenario(t, 'policy-disabled-midway').out.r1
  assert.equal(mid.steps.length, 1)
  assert.equal(mid.stopReason, 'HOST_POLICY_DISABLED')
  assert.equal(mid.routeCountAfter, 1)
  const start = runScenario(t, 'policy-disabled-start').out.r1
  assert.equal(start.steps.length, 0)
  assert.equal(start.stopReason, 'HOST_POLICY_DISABLED')
  assert.equal(start.routeCountAfter, 0)
})

test('H6 在途取消保留已用名额且不补发，取消后未执行槽位也不超配额', (t) => {
  const { out } = runScenario(t, 'cancel-keeps-slot')
  assert.equal(out.r1.steps.length, 2)
  assert.equal(out.r1.steps[1].outcome, 'cancelled')
  assert.equal(out.r1.routeCountAfter, 2)
  assert.ok(out.afterCancelFetch <= 2, '取消后未发出第 3 个槽位')
  assert.equal(out.r2.steps.length, 0, '中断后重开不补跑剩余槽位')
  assert.equal(out.r2.routeCountAfter, 2)
  assert.equal(out.records.length, 2, '取消后第二次运行零新增底层 fetch')
})

test('H8 响应回传 model 不匹配或缺失时如实标 model-mismatch / unknown-model，不冒充命中', (t) => {
  const mm = runScenario(t, 'model-mismatch').out
  assert.equal(mm.r1.realModelTested, false)
  assert.ok(mm.r1.steps.every((s) => s.verificationState === 'model-mismatch' && s.returnedModel === 'deepseek-other-returned-model'))
  assert.equal(mm.r1.modelHitStatus, 'unknown')
  const ms = runScenario(t, 'model-missing').out
  assert.equal(ms.r1.realModelTested, false)
  assert.ok(ms.r1.steps.every((s) => s.verificationState === 'unknown-model' && s.returnedModel === null))
  assert.equal(ms.r1.modelHitStatus, 'unknown')
})

test('H7 无密钥或空密钥在创建账本/适配器/出网前阻断', (t) => {
  const { out } = runScenario(t, 'missing-key')
  assert.equal(out.errorCode, 'MISSING_OR_INVALID_KEY')
  assert.equal(out.fetchCount, 0)
  assert.equal(out.ledgerFileCreated, false)
})
