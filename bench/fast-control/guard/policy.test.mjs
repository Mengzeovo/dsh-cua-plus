import test from 'node:test'
import assert from 'node:assert/strict'
import { validateTaskInput, isTaskBusinessMethod, BUSINESS_ALLOWED_METHODS } from '../../../fast-control/guard/policy.mjs'
import { buildTwoStepProgram, buildPreflightProgram } from '../../../fast-control/guard/program.mjs'
import { checkIndependentReceipts } from '../../../fast-control/guard/receipt-check.mjs'

const baseInput = () => ({
  taskId: 't05-pure-1',
  optIn: { enabled: true, source: 'explicit-task-optin' },
  appHandle: 'appB', windowId: '202',
  steps: [
    { method: 'setValue', params: { elementId: '1/2/101', value: 'v1' }, verifyContains: 'v1' },
    { method: 'invoke', params: { elementId: '1/2/102' }, verifyContains: 'BTN_DONE_05' },
  ],
})

test('纯策略：默认白名单不含前台提升/系统输入/剪贴板/滚动', () => {
  for (const m of ['activate', 'show', 'paste', 'scroll', 'launchApp', 'click', 'sendKeyEvent']) assert.equal(isTaskBusinessMethod(m), false, m)
  assert.deepEqual([...BUSINESS_ALLOWED_METHODS].sort(), ['invoke', 'pressKey', 'setValue', 'typeText'])
})

test('纯策略：自报布尔 authorized、缺失显式 optIn、systemInput 升级、换目标一律拒绝', () => {
  assert.equal(validateTaskInput({ ...baseInput(), authorized: true }).ok, false)
  const noOpt = baseInput(); delete noOpt.optIn
  assert.equal(validateTaskInput(noOpt).code, 'TASK_OPT_IN_REQUIRED')
  assert.equal(validateTaskInput({ ...baseInput(), optIn: { enabled: true } }).code, 'TASK_OPT_IN_REQUIRED')
  const sys = baseInput(); sys.steps[0].params.useSystemInput = true
  assert.equal(validateTaskInput(sys).code, 'SYSTEM_INPUT_FORBIDDEN')
  const wrongWin = baseInput(); wrongWin.steps[1].params.windowId = '999'
  assert.equal(validateTaskInput(wrongWin).code, 'TARGET_MISMATCH')
  assert.equal(validateTaskInput({ ...baseInput(), otherWindowId: '202' }).code, 'SAME_WINDOW_TAB_REFUSED')
  assert.equal(validateTaskInput({ ...baseInput(), topologyKind: 'browser-two-tabs' }).code, 'SAME_WINDOW_TAB_REFUSED')
})

test('纯策略：正常两步规范化剥离 snapshotId/useSystemInput 并保留有界等待和预算', () => {
  const raw = baseInput()
  raw.steps[0].params.snapshotId = 'old-snapshot'
  raw.waitBeforeSecond = { containsText: 'READY', timeoutMs: 400, intervalMs: 50 }
  const v = validateTaskInput(raw)
  assert.equal(v.ok, true, JSON.stringify(v))
  assert.equal(v.value.steps[0].params.snapshotId, undefined)
  assert.equal(v.value.guardDurationMs > v.value.deadlineMs, true)
  assert.throws(() => { v.value.steps[0].method = 'activate' })
})

test('纯策略：缺少或空白 verifyContains 一律拒绝，不允许无条件当成功', () => {
  const missing = baseInput(); delete missing.steps[0].verifyContains
  assert.equal(validateTaskInput(missing).ok, false)
  assert.equal(validateTaskInput(missing).code, 'VERIFICATION_REQUIRED')
  const empty = baseInput(); empty.steps[1].verifyContains = ''
  assert.equal(validateTaskInput(empty).code, 'VERIFICATION_REQUIRED')
  const blank = baseInput(); blank.steps[0].verifyContains = '   '
  assert.equal(validateTaskInput(blank).code, 'VERIFICATION_REQUIRED')
})

test('程序生成：注入字符串只作为 JSON 字面量，不产生可执行代码且语法有效', () => {
  const raw = baseInput()
  raw.taskId = 'safe'
  raw.steps[0].params.value = "'}); globalThis.__PWNED = true; //"
  raw.waitBeforeSecond = { containsText: "${alert(1)}\"", timeoutMs: 200, intervalMs: 50 }
  const v = validateTaskInput(raw)
  assert.equal(v.ok, true, JSON.stringify(v))
  const code = buildTwoStepProgram(v.value)
  assert.equal(code.includes('globalThis.__PWNED = true; //\n'), false)
  assert.equal(/eval\s*\(|new Function/.test(code), false)
  const wrapped = new Function('return async (tools, inspect) => {' + code + '}')
  assert.equal(typeof wrapped, 'function')
  const pre = buildPreflightProgram({ appHandle: 'a', windowId: '202' })
  assert.equal(typeof new Function('return async (tools, inspect) => {' + pre + '}'), 'function')
})

test('独立核验：intent < touch < dispatch 且 touch 后零副作用才通过；schedule-only 不算真实介入', () => {
  // 构造负例：t2 意图 t=1000，触碰 t=1015，第二步在 t=1030 仍发生实际副作用。
  const probeBad = {
    deliveries: [{ seq: 1, performedAt: 990, windowId: 202, isPeer: false }, { seq: 2, performedAt: 1030, windowId: 202, isPeer: false }],
    interventions: [{ kind: 'external-touch-delivered', eventAt: 1015, windowHwnd: 202, actorKind: 'external-input', delivered: true }],
    schedules: [],
  }
  const reportBad = { outcome: 'verified-completed', businessDispatchedCount: 2, stopReason: null, stopCategory: null }
  const bad = checkIndependentReceipts({ report: reportBad, probe: probeBad, protectedWindowIds: [202, 203], expectTakeover: true })
  assert.equal(bad.ok, false)
  assert.ok(bad.failures.some(f => f.code === 'BUSINESS_SIDE_EFFECT_AT_OR_AFTER_TOUCH'))

  // 正例：t1 已投递 990，触碰 1015 真实送达，第二步被否决零副作用。
  const probeGood = { ...probeBad, deliveries: [probeBad.deliveries[0]] }
  const reportGood = { outcome: 'yielded', businessDispatchedCount: 1, stopReason: 'user-takeover', stopCategory: 'takeover' }
  const good = checkIndependentReceipts({ report: reportGood, probe: probeGood, protectedWindowIds: [202, 203], expectTakeover: true })
  assert.equal(good.ok, true, JSON.stringify(good.failures))

  // schedule-only：计划触碰但未真实送达，绝不能出现 user-takeover；若只有 schedule-only 且任务正常完成，核验通过且 actor 非用户。
  const probeSched = { deliveries: probeBad.deliveries, interventions: [], schedules: [{ kind: 'scheduled-touch-only', scheduledAt: 1015, delivered: false }] }
  const badSchedReport = { outcome: 'yielded', businessDispatchedCount: 2, stopReason: 'user-takeover', stopCategory: 'takeover' }
  const sBad = checkIndependentReceipts({ report: badSchedReport, probe: probeSched, protectedWindowIds: [202, 203] })
  assert.equal(sBad.ok, false)
  assert.ok(sBad.failures.some(f => f.code === 'USER_TAKEOVER_WITHOUT_DELIVERED_TOUCH_RECEIPT'))

  // 只有 A / 无关弹窗活动：若被误标 user-takeover，独立核验拒绝。
  const probeA = { deliveries: probeBad.deliveries, interventions: [{ kind: 'external-touch-delivered', eventAt: 1015, windowHwnd: 101, actorKind: 'external-input', delivered: true }], schedules: [] }
  const aFalse = checkIndependentReceipts({ report: { outcome: 'yielded', businessDispatchedCount: 2, stopReason: 'user-takeover', stopCategory: 'takeover' }, probe: probeA, protectedWindowIds: [202, 203], touchOnlyNonTarget: true })
  assert.equal(aFalse.ok, false)
  const aTrue = checkIndependentReceipts({ report: { outcome: 'verified-completed', businessDispatchedCount: 2, stopReason: null, stopCategory: null }, probe: probeA, protectedWindowIds: [202, 203], touchOnlyNonTarget: true })
  assert.equal(aTrue.ok, true, JSON.stringify(aTrue.failures))
})

test('独立核验：actorKind 必须由原生来源给出，缺 actorKind 不用时间窗猜测', () => {
  const probe = { deliveries: [], interventions: [{ kind: 'external-touch-delivered', eventAt: 1015, windowHwnd: 202, delivered: true }], schedules: [] }
  const r = checkIndependentReceipts({ report: { outcome: 'yielded', businessDispatchedCount: 0, stopReason: 'user-takeover', stopCategory: 'takeover' }, probe, protectedWindowIds: [202, 203] })
  assert.equal(r.ok, false)
  assert.ok(r.failures.some(f => f.code === 'INTERVENTION_ACTOR_NOT_FROM_NATIVE_SOURCE'))
})
