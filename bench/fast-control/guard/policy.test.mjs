import test from 'node:test'
import assert from 'node:assert/strict'
import { validateTaskInput, isTaskBusinessMethod, BUSINESS_ALLOWED_METHODS, extractErrorCode, classifyToolFailure, readNodeValue, resolveTerminalState } from '../../../fast-control/guard/policy.mjs'
import { buildTwoStepProgram, buildPreflightProgram } from '../../../fast-control/guard/program.mjs'

const baseInput = () => ({
  taskId: 't05-pure-1',
  optIn: { enabled: true, source: 'explicit-task-optin' },
  appHandle: 'appB', windowId: '202',
  steps: [
    { method: 'setValue', params: { elementId: '1/2/101', value: 'v1' } },
    { method: 'setValue', params: { elementId: '1/2/102', value: 'v2' } },
  ],
})

test('纯策略：白名单收窄为可单节点验证的 setValue，拒绝焦点不明/复合/不可单节点核实方法', () => {
  for (const m of ['activate', 'show', 'paste', 'scroll', 'click', 'sendKeyEvent', 'typeText', 'pressKey', 'invoke', 'toggleMouse']) assert.equal(isTaskBusinessMethod(m), false, m)
  assert.deepEqual([...BUSINESS_ALLOWED_METHODS], ['setValue'])
  for (const m of ['typeText', 'pressKey', 'invoke']) {
    const inp = baseInput(); inp.steps[0] = { method: m, params: m === 'pressKey' ? { key: 'a' } : m === 'typeText' ? { text: 'x' } : { elementId: '1/2/101' } }
    const r = validateTaskInput(inp)
    assert.equal(r.ok, false, m); assert.equal(r.code, 'METHOD_NOT_ALLOWED', m)
  }
})

test('纯策略：非空修饰键、空/不可精确比对 value、坏 elementId 一律事前拒绝', () => {
  const mod = baseInput(); mod.steps[0].params.modifiers = ['ctrl']
  assert.equal(validateTaskInput(mod).code, 'MODIFIERS_FORBIDDEN')
  for (const badVal of ['', 'a"b', 'line\nbreak', 'x'.repeat(513), 123]) {
    const inp = baseInput(); inp.steps[0].params.value = badVal
    assert.equal(validateTaskInput(inp).code, 'VERIFICATION_UNPROVABLE', String(badVal))
  }
  const badEl = baseInput(); badEl.steps[0].params.elementId = ''
  assert.equal(validateTaskInput(badEl).code, 'INVALID_TASK_PARAMS')
})

test('纯策略：自报布尔、缺显式 optIn、systemInput、换目标、同窗标签一律拒绝', () => {
  assert.equal(validateTaskInput({ ...baseInput(), authorized: true }).ok, false)
  const noOpt = baseInput(); delete noOpt.optIn
  assert.equal(validateTaskInput(noOpt).code, 'TASK_OPT_IN_REQUIRED')
  const sys = baseInput(); sys.steps[0].params.useSystemInput = true
  assert.equal(validateTaskInput(sys).code, 'SYSTEM_INPUT_FORBIDDEN')
  const wrongWin = baseInput(); wrongWin.steps[1].params.windowId = '999'
  assert.equal(validateTaskInput(wrongWin).code, 'TARGET_MISMATCH')
  assert.equal(validateTaskInput({ ...baseInput(), otherWindowId: '202' }).code, 'SAME_WINDOW_TAB_REFUSED')
  assert.equal(validateTaskInput({ ...baseInput(), topologyKind: 'browser-two-tabs' }).code, 'SAME_WINDOW_TAB_REFUSED')
})

test('纯策略：规范化与 waitBeforeSecond 只针对明确目标节点 containsValue，拒绝全树条件', () => {
  const raw = baseInput(); raw.steps[0].params.snapshotId = 'old'
  raw.waitBeforeSecond = { containsText: 'GATE' , timeoutMs: 400, intervalMs: 50 }
  assert.equal(validateTaskInput(raw).code, 'INVALID_TASK_INPUT')
  raw.waitBeforeSecond = { elementId: '1/2/103', containsValue: 'GATE', timeoutMs: 400, intervalMs: 50 }
  const v = validateTaskInput(raw)
  assert.equal(v.ok, true, JSON.stringify(v))
  assert.equal(v.value.steps[0].params.snapshotId, undefined)
  assert.deepEqual(v.value.steps[0], { method: 'setValue', params: { elementId: '1/2/101', value: 'v1' } })
  assert.equal(v.value.waitBeforeSecond.elementId, '1/2/103')
  assert.throws(() => { v.value.steps[0].method = 'invoke' })
})

test('读取 rc.4 表单的真实 Edit 行，不把标签、提示或伪造编号当作字段值', () => {
  const before = "  - [42/76481120] Edit focused valueWritable=true selectionWritable=true \"文本 1\" = \"\" automationId=\"text1\" selection=[0,0] patterns=[\"Value\", \"Text\"]"
  const after = "  - [42/76481120] Edit valueWritable=true selectionWritable=true \"文本 1\" = \"rc4-97b222d9-fa38\" automationId=\"text1\" selection=[0,0] patterns=[\"Value\", \"Text\"]"
  assert.equal(readNodeValue(before, '42/76481120').value, '')
  assert.equal(readNodeValue(after, '42/76481120').value, 'rc4-97b222d9-fa38')
  assert.equal(readNodeValue('- [1] Edit valueWritable=true "[2]" = "fake"', '2').ok, false)
  assert.equal(readNodeValue('- [2] Edit valueWritable=true "none" helpText="fake"', '2').ok, false)
  assert.equal(readNodeValue('- [2] Edit valueWritable=true "text" = "a\\\\b"', '2').value, 'a\\b')
})

test('readNodeValue：只认目标节点行的 value 属性，缺目标/多目标/无 value 均不通过', () => {
  const tree = '- [1/2/101] Edit valueWritable=true = "one"\n- [1/2/102] Edit valueWritable=true = "target-x"\nlabel target-x'
  assert.deepEqual(readNodeValue(tree, '1/2/102').value, 'target-x')
  assert.equal(readNodeValue(tree, '9/9/9').ok, false)
  assert.equal(readNodeValue(tree + '\n- [1/2/101] Edit valueWritable=true = "two"', '1/2/101').reason, 'ambiguous')
  assert.equal(readNodeValue('- [1/2/101] Text "plain"', '1/2/101').ok, false)
})

test('共享错误分类：tool call aborted 映射一致、BATCH_GUARD_STOPPED 保留具体 detail、缺布尔值记 null', () => {
  assert.equal(extractErrorCode('Error: tool call aborted'), 'ABORTED')
  assert.equal(extractErrorCode('tool call aborted before dispatch'), 'ABORTED_BEFORE_DISPATCH')
  const g = classifyToolFailure({ message: 'BATCH_GUARD_STOPPED: user-takeover (takeover)', code: 'BATCH_GUARD_STOPPED' })
  assert.equal(g.dispatched, false); assert.equal(g.detail, 'user-takeover')
  const c = classifyToolFailure({ message: 'tool call aborted', code: 'ABORTED' })
  assert.equal(c.code, 'ABORTED'); assert.equal(c.dispatched, null)
  assert.equal(classifyToolFailure({ message: 'USER_ACTIVE: was not performed' }).dispatched, false)
  assert.equal(classifyToolFailure({ message: 'USER_ACTIVE: uncertain' }).dispatched, null)
  assert.equal(classifyToolFailure({ message: '', dispatched: true }).dispatched, true)
})

test('resolveTerminalState：取消时未知/在途派发优先于 cancelled，保留 dialog-shown 等类别', () => {
  assert.equal(resolveTerminalState({ stopCategory: 'cancelled', cancelledByCaller: true, unknownBusinessResults: 1 }).outcome, 'dispatched-unknown')
  assert.equal(resolveTerminalState({ stopCategory: 'cancelled', inFlightBusinessAtStop: true }).outcome, 'dispatched-unknown')
  assert.equal(resolveTerminalState({ stopCategory: 'cancelled' }).outcome, 'cancelled')
  assert.equal(resolveTerminalState({ stopCategory: 'dialog-shown', stopReason: 'dialog-shown', businessDispatchedCount: 1 }).outcome, 'yielded')
  assert.equal(resolveTerminalState({ stopCategory: 'busy', stopReason: 'USER_ACTIVE', businessDispatchedCount: 0 }).outcome, 'needs-confirmation')
  assert.equal(resolveTerminalState({ stopCategory: 'deadline', stopReason: 'TASK_DEADLINE_EXCEEDED', businessDispatchedCount: 1 }).outcome, 'needs-confirmation')
})

test('程序生成：内嵌共享分类与节点解析函数，不含全树 verifyContains 子串判断且注入安全', () => {
  const raw = baseInput(); raw.steps[0].params.value = "'}); globalThis.__PWNED = true; //"
  // 含双引号会被节点验证拒绝，这里用不含双引号的注入串验证模板安全
  raw.steps[0].params.value = "'}); globalThis.__PWNED = true; //"
  const v0 = validateTaskInput(raw)
  assert.equal(v0.ok, true, JSON.stringify(v0)) // 不含双引号，值内单引号仅作 JSON 字面量
  const code = buildTwoStepProgram(v0.value)
  assert.equal(code.includes('step.verifyContains'), false)
  assert.equal(code.includes('readNodeValue'), true)
  assert.equal(code.includes('classifyToolFailure'), true)
  assert.equal(code.includes('__PWNED = true; //\n'), false)
  const wrapped = new Function('return async (tools, inspect) => {' + code + '}')
  assert.equal(typeof wrapped, 'function')
  const pre = buildPreflightProgram({ appHandle: 'a', windowId: '202' })
  assert.equal(typeof new Function('return async (tools, inspect) => {' + pre + '}'), 'function')
})
