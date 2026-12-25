import test from 'node:test'
import assert from 'node:assert/strict'
import { zstdCompressSync } from 'node:zlib'
import { extractTiming, decodeSessionText, parseSessionLog } from './extract.mjs'

const T = 100_000
const msg = (seq, time, turn, step, content, stream, usage) => ({
  type: 'assistant/message', seq, time,
  data: { turn, step, message: { role: 'assistant', source: { kind: 'model', provider: 'provA', model: 'modelX' }, content }, stream, usage },
})

function baseSession() {
  const header = { type: 'session', version: 4, id: 'session-real-1', createdAt: T, cwd: 'C:/lab/run1', agentPreset: 'ptc' }
  const events = [
    { type: 'user/message', seq: 0, time: T, data: { content: [{ type: 'text', text: '任务' }], source: { kind: 'user' } } },
    { type: 'turn/start', seq: 1, time: T + 50, data: { turn: 1 } },
    { type: 'step/start', seq: 2, time: T + 100, data: { turn: 1, step: 1 } },
    msg(3, T + 1100, 1, 1, [{ type: 'tool-call', id: 'tc1', name: 'run_code', arguments: '{}' }], [
      { type: 'chunk', time: T + 400, chunk: { type: 'block-start', blockType: 'tool-call' } },
      { type: 'tool-call-chunks', time0: T + 400, dt: [0, 100, 200], index: 0, name: 'run_code', args: ['{"code"'] },
      { type: 'chunk', time: T + 950, chunk: { type: 'block-end', index: 0 } },
      { type: 'chunk', time: T + 1000, chunk: { type: 'finish', reason: { kind: 'tool-calls' } } },
      { type: 'chunk', time: T + 1000, chunk: { type: 'usage' } },
    ], { inputTokens: 100, outputTokens: 50, totalTokens: 150 }),
    { type: 'tool/call', seq: 4, time: T + 1050, data: { turn: 1, step: 1, callId: 'tc1', name: 'run_code', arguments: '{"code":"..."}' } },
    { type: 'tool/ptc-dispatch-start', seq: 5, time: T + 1100, data: { subCallId: 'sub1', rootCallId: 'tc1', parentCallId: 'tc1', name: 'cua', arguments: { method: 'getState', params: { appHandle: 'a' } } } },
    { type: 'tool/ptc-dispatch', seq: 6, time: T + 1400, data: { subCallId: 'sub1', rootCallId: 'tc1', name: 'cua', arguments: { method: 'getState', params: { appHandle: 'a' } }, isError: false, content: [{ type: 'text', text: 'x'.repeat(1000) }] } },
    { type: 'tool/ptc-dispatch-start', seq: 7, time: T + 1450, data: { subCallId: 'sub2', rootCallId: 'tc1', parentCallId: 'tc1', name: 'cua', arguments: { method: 'getAccessibilityTree', params: {} } } },
    { type: 'tool/ptc-dispatch', seq: 8, time: T + 1600, data: { subCallId: 'sub2', rootCallId: 'tc1', name: 'cua', arguments: { method: 'getAccessibilityTree', params: {} }, isError: false, content: [{ type: 'text', text: 'y'.repeat(500) }] } },
    { type: 'tool/ptc-dispatch-start', seq: 9, time: T + 1500, data: { subCallId: 'sub3', rootCallId: 'tc1', parentCallId: 'tc1', name: 'cua', arguments: { method: 'setValue', params: { value: 'v' } } } },
    { type: 'tool/ptc-dispatch', seq: 10, time: T + 1620, data: { subCallId: 'sub3', rootCallId: 'tc1', name: 'cua', arguments: { method: 'setValue', params: { value: 'v' } }, isError: false, content: [{ type: 'text', text: '{"dispatched":true,"foregroundChanged":true}' }] } },
    { type: 'tool/result', seq: 11, time: T + 1650, surfaceOp: 'append', data: { turn: 1, step: 1, message: { role: 'tool', toolCallId: 'tc1', content: [{ type: 'text', text: 'ok' }] } } },
    { type: 'step/end', seq: 12, time: T + 1700, data: { turn: 1, step: 1 } },
    { type: 'step/start', seq: 13, time: T + 1800, data: { turn: 1, step: 2 } },
    msg(14, T + 2600, 1, 2, [{ type: 'text', text: '已完成' }], [
      { type: 'chunk', time: T + 2100, chunk: { type: 'block-start', blockType: 'text' } },
      { type: 'chunk', time: T + 2550, chunk: { type: 'finish', reason: { kind: 'stop' } } },
    ], { inputTokens: 120, outputTokens: 20, totalTokens: 140 }),
    { type: 'step/end', seq: 15, time: T + 2600, data: { turn: 1, step: 2 } },
    { type: 'turn/end', seq: 16, time: T + 2650, data: { turn: 1, reason: { kind: 'completed' } } },
  ]
  return { header, events, toJsonl: () => [header, ...events].map(e => JSON.stringify(e)).join('\n') }
}

test('真实 session-v4 事件提取：首响应/完整指令、互斥分段不重复相加、嵌套 PTC 合并', () => {
  const s = baseSession()
  const r = extractTiming(s.toJsonl())
  assert.equal(r.format, 'session-v4')
  assert.equal(r.sessionId, 'session-real-1')
  assert.equal(r.timingsAvailable, true)
  assert.equal(r.startMs, T + 50)
  assert.equal(r.endMs, T + 2650)
  assert.equal(r.endToEndMs, 2600)
  assert.equal(r.completedTurn, true)
  assert.equal(r.turnReason.kind, 'completed')

  // 互斥分段：model=[1100..2000]=900 与 [2800..3550]=750 共 1650；tool 外层 [2050..2650] 并集 600（内部嵌套 ptc 不重复相加）
  assert.equal(r.segments.modelMs, 1650)
  assert.equal(r.segments.toolMs, 600)
  assert.equal(r.segments.approvalMs, 0)
  assert.equal(r.segments.otherOrUnattributedMs, 350)
  assert.equal(r.segments.sumMs, r.endToEndMs)
  assert.equal(r.segments.modelMs + r.segments.toolMs + r.segments.approvalMs + r.segments.otherOrUnattributedMs, r.endToEndMs)

  assert.equal(r.steps.length, 2)
  assert.equal(r.steps[0].firstResponseMs, 300)
  assert.equal(r.steps[0].completeInstructionMs, 900)
  assert.equal(r.steps[0].completeBasis, 'finish-chunk')
  assert.equal(r.steps[1].completeInstructionMs, 750)
  assert.equal(r.steps[0].toolCalls, 1)

  assert.equal(r.models.main.responses, 2)
  assert.equal(r.models.main.totalAttempts, 2)
  assert.equal(r.models.main.retries, 0)
  assert.equal(r.models.main.usage.totalTokens, 290)
  assert.equal(r.models.dedicated, null)
  assert.equal(r.models.totalRequestsComplete, false)
  assert.deepEqual(r.models.observed, [{ provider: 'provA', model: 'modelX' }])

  assert.equal(r.cua.calls, 3)
  assert.equal(r.cua.reads, 2)
  assert.equal(r.cua.actions, 1)
  assert.equal(r.cua.other, 0)
  assert.equal(r.cua.actionMethods.setValue, 1)
  // CUA 区间并集：[1100..1400]=300 + [1450..1620] 合并 =170，共 470（非加性指标）
  assert.equal(r.cua.totalDurationMs, 470)
  assert.equal(r.cua.foregroundChangedTrue, 1)
  assert.equal(r.cua.statusReadTextBytes, 1500)
  assert.equal(r.cua.statusReads, 2)
  assert.equal(r.pageWaitMs, null)

  // 外部提交/进程时间只作兜底和 externalWallMs 单列；endToEndMs 按规格从宿主接受（turn/start）到 turn/end
  const ext = extractTiming(s.toJsonl(), { roundStartedAtMs: T - 5000, roundEndedAtMs: T + 9000 })
  assert.equal(ext.startMs, T + 50)
  assert.equal(ext.endMs, T + 2650)
  assert.equal(ext.endToEndMs, 2600)
  assert.equal(ext.externalWallMs, 14000)
})

test('zstd 多帧拼接压缩 Buffer 与 JSON 数组输入解码一致', () => {
  const s = baseSession()
  const jsonl = s.toJsonl()
  const mid = Math.floor(jsonl.length / 2)
  // 在换行处切两段分别压缩拼接成多帧 zstd 文件
  const cut = jsonl.lastIndexOf('\n', mid)
  const multi = Buffer.concat([
    zstdCompressSync(Buffer.from(jsonl.slice(0, cut + 1), 'utf8')),
    zstdCompressSync(Buffer.from(jsonl.slice(cut + 1), 'utf8')),
  ])
  assert.equal(decodeSessionText(multi), jsonl)
  const a = extractTiming(multi)
  const b = extractTiming(s.events.map(e => ({ ...e }))) // 纯事件数组（无 header）也能解析
  assert.equal(a.endToEndMs, 2600)
  assert.equal(b.endToEndMs, 2600)
  assert.equal(parseSessionLog(multi).format, 'session-v4')
})

test('重试/assistant/attempt 计费与请求次数、一决策多调用、审批区间优先不重复相加', () => {
  const header = { type: 'session', version: 4, id: 'session-retry', createdAt: T, agentPreset: 'ptc' }
  const events = [
    { type: 'turn/start', seq: 0, time: T, data: { turn: 1 } },
    { type: 'step/start', seq: 1, time: T + 100, data: { turn: 1, step: 1 } },
    { type: 'assistant/attempt', seq: 2, time: T + 900, data: { turn: 1, step: 1, stream: [
      { type: 'chunk', time: T + 500, chunk: { type: 'block-start', blockType: 'text' } },
      { type: 'chunk', time: T + 800, chunk: { type: 'finish', reason: { kind: 'error', failure: { message: '429', status: 429 } } } },
      { type: 'chunk', time: T + 800, chunk: { type: 'usage', usage: { inputTokens: 80, outputTokens: 10, totalTokens: 90 } } },
    ] } },
    { type: 'llm/retry', seq: 3, time: T + 850, data: { turn: 1, step: 1, retry: 1, maxRetries: 3 } },
    { type: 'session/title-llm-request', seq: 4, time: T + 120, data: { route: { provider: 'provA', model: 'titleModel' }, messageSeqs: [0] } },
    msg(5, T + 2000, 1, 1, [
      { type: 'tool-call', id: 'a', name: 'cua', arguments: '{"method":"getState"}' },
      { type: 'tool-call', id: 'b', name: 'cua', arguments: '{"method":"click"}' },
    ], [
      { type: 'chunk', time: T + 1400, chunk: { type: 'block-start', blockType: 'tool-call' } },
      { type: 'chunk', time: T + 1950, chunk: { type: 'finish', reason: { kind: 'tool-calls' } } },
    ], { inputTokens: 100, outputTokens: 40, totalTokens: 140 }),
    // 直接 cua 工具调用（非 PTC 包装）：getState 与 click 并行
    { type: 'tool/call', seq: 6, time: T + 2050, data: { turn: 1, step: 1, callId: 'a', name: 'cua', arguments: '{"method":"getState","params":{}}' } },
    { type: 'tool/call', seq: 7, time: T + 2060, data: { turn: 1, step: 1, callId: 'b', name: 'cua', arguments: '{"method":"click","params":{}}' } },
    { type: 'approval/asked', seq: 8, time: T + 2070, data: { id: 'ap1' } },
    { type: 'approval/decided', seq: 9, time: T + 2370, data: { id: 'ap1', decision: 'allow' } },
    { type: 'tool/result', seq: 10, time: T + 2500, surfaceOp: 'append', data: { turn: 1, step: 1, message: { role: 'tool', toolCallId: 'a', content: [{ type: 'text', text: '{"tree":"abc"}' }] } } },
    { type: 'tool/result', seq: 11, time: T + 2520, surfaceOp: 'append', data: { turn: 1, step: 1, message: { role: 'tool', toolCallId: 'b', content: [{ type: 'text', text: '{"dispatched":true,"foregroundChanged":false}' }] } } },
    { type: 'step/end', seq: 12, time: T + 2550, data: { turn: 1, step: 1 } },
    { type: 'turn/end', seq: 13, time: T + 2600, data: { turn: 1, reason: { kind: 'completed' } } },
  ]
  const r = extractTiming({ sessionLog: [header, ...events].map(e => JSON.stringify(e)).join('\n') })
  assert.equal(r.models.main.failedAttempts, 1)
  assert.equal(r.models.main.responses, 1)
  assert.equal(r.models.main.totalAttempts, 2)
  assert.equal(r.models.main.retries, 1)
  assert.equal(r.models.main.usage.totalTokens, 230) // 90 + 140，不丢重试 token
  // 主辅请求次数：主模型尝试 = responses(1) + failedAttempts(1) = 2；加已知辅助标题请求 1 → 3；llm/retry 不重复计入
  assert.equal(r.models.main.totalAttempts, 2)
  assert.equal(r.models.mainAuxRequests, 3)
  assert.equal(r.models.dedicated, null)
  assert.equal(r.models.totalRequests, null)
  assert.equal(r.models.totalRequestsComplete, false)
  assert.equal(r.models.auxiliary.titleRequests, 1)
  assert.equal(r.steps[0].toolCalls, 2)
  // 首响应来自第一次尝试的流块（500-100=400），完整指令以最终提交消息 finish（1950-100=1850）计
  assert.equal(r.steps[0].firstResponseMs, 400)
  assert.equal(r.steps[0].firstCommittedResponseMs, 1300)
  assert.equal(r.steps[0].completeInstructionMs, 1850)

  // 审批 [2070..2370]=300ms 优先于工具区间 [2050..2520]，不能重复计入 toolMs
  assert.equal(r.segments.approvalMs, 300)
  // 模型区间 [100..1950]（1850）；工具 [2050..2520] 去掉审批 [2070..2370] 后剩 [2050..2070]=20 + [2370..2520]=150 = 170
  assert.equal(r.segments.modelMs, 1850)
  assert.equal(r.segments.toolMs, 170)
  assert.equal(r.segments.otherOrUnattributedMs, 2600 - 1850 - 170 - 300)
  assert.equal(r.segments.otherOrUnattributedMs, 280)
  assert.equal(r.cua.calls, 2)
  assert.equal(r.cua.reads, 1)
  assert.equal(r.cua.actions, 1)
  assert.equal(r.cua.foregroundChangedTrue, 0)
  assert.equal(r.cua.statusReadTextBytes, Buffer.byteLength('{"tree":"abc"}'))
})

test('缺失完成事件/未闭合工具/--json 输入：未知记 null，绝不补假数或拿截断字节冒充完整大小', () => {
  const header = { type: 'session', version: 4, id: 's-open', createdAt: T }
  const events = [
    { type: 'turn/start', seq: 0, time: T, data: { turn: 1 } },
    { type: 'step/start', seq: 1, time: T + 10, data: { turn: 1, step: 1 } },
    { type: 'tool/call', seq: 2, time: T + 20, data: { turn: 1, step: 1, callId: 'u1', name: 'cua', arguments: '{"method":"getState"}' } },
  ]
  const r = extractTiming([header, ...events].map(e => JSON.stringify(e)).join('\n'))
  assert.equal(r.completedTurn, false)
  assert.equal(r.endToEndMs, null)
  assert.equal(r.steps[0].completeInstructionMs, null)
  assert.equal(r.steps[0].incomplete, true)
  assert.equal(r.unclosed.tools, 1)
  assert.equal(r.cua.totalDurationMs, null)

  const ndjson = [
    { type: 'session', sessionId: 's-open', cwd: 'C:/lab' },
    { type: 'status', phase: 'turn_start', turn: 1 },
    { type: 'status', phase: 'step_start', turn: 1, step: 1 },
    { type: 'tool_call', callId: 'c1', tool: 'cua', input: { method: 'getState', params: {} } },
    { type: 'tool_result', callId: 'c1', status: 'completed', result: 'a'.repeat(100) },
    { type: 'tool_call', callId: 'c2', tool: 'cua', input: { method: 'getAccessibilityTree', params: {} } },
    { type: 'tool_result', callId: 'c2', status: 'completed', result: 'b'.repeat(8192), truncated: true },
    { type: 'status', phase: 'turn_end', turn: 1, reason: { kind: 'completed' } },
    { type: 'final', sessionId: 's-open', reason: { kind: 'completed' }, text: '好了' },
  ].map(x => JSON.stringify(x)).join('\n')
  const j = extractTiming(ndjson)
  assert.equal(j.format, 'headless-json')
  assert.equal(j.timingsAvailable, false)
  assert.equal(j.endToEndMs, null)
  assert.equal(j.cua.calls, 2)
  assert.equal(j.cua.reads, 2)
  assert.equal(j.cua.statusReadTextBytes, null) // 截断时不能给假精确值
  assert.ok(j.cua.statusReadTextBytesLowerBound >= 8192 + 100)
  assert.equal(j.models.main.responses, null)

  // 联合输入：session 日志 + headless --json 交叉核对 sessionId 与最终 reason
  const s = baseSession()
  const goodJson = [
    { type: 'session', sessionId: 'session-real-1', cwd: 'C:/lab/run1' },
    { type: 'status', phase: 'turn_start', turn: 1 },
    { type: 'final', sessionId: 'session-real-1', reason: { kind: 'completed' }, text: '已完成' },
  ].map(x => JSON.stringify(x)).join('\n')
  const both = extractTiming({ sessionLog: s.toJsonl(), headlessJson: goodJson })
  assert.equal(both.crossCheck.ok, true)
  const badJson = goodJson.replace('session-real-1', 'session-OTHER')
  const bad = extractTiming({ sessionLog: s.toJsonl(), headlessJson: badJson })
  assert.equal(bad.crossCheck.ok, false)
  assert.equal(bad.sessionMismatch, true)
})
test('显式提供专用模型请求遥测后主辅与总计请求数完整可核对，重试不重复计', () => {
  const header = { type: 'session', version: 4, id: 's-tele', createdAt: T }
  const evs = [
    header,
    { type: 'turn/start', seq: 0, time: T, data: { turn: 1 } },
    { type: 'step/start', seq: 1, time: T + 10, data: { turn: 1, step: 1 } },
    { type: 'assistant/attempt', seq: 2, time: T + 200, data: { turn: 1, step: 1, stream: [{ type: 'chunk', time: T + 200, chunk: { type: 'usage', usage: { inputTokens: 10, outputTokens: 1, totalTokens: 11 } } }] } },
    { type: 'llm/retry', seq: 3, time: T + 210, data: { turn: 1, step: 1, retry: 1 } },
    { type: 'assistant/message', seq: 4, time: T + 900, data: { turn: 1, step: 1, message: { role: 'assistant', source: { kind: 'model', provider: 'p', model: 'm' }, content: [{ type: 'text', text: 'ok' }] }, stream: [{ type: 'chunk', time: T + 800, chunk: { type: 'finish' } }], usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } } },
    { type: 'session/title-llm-request', seq: 5, time: T + 50, data: { route: { provider: 'p', model: 't' } } },
    { type: 'turn/end', seq: 6, time: T + 950, data: { turn: 1, reason: { kind: 'completed' } } },
  ]
  const r = extractTiming({ sessionLog: evs.map(e => JSON.stringify(e)).join('\n'), dedicatedRequests: 4 })
  assert.equal(r.models.main.totalAttempts, 2) // 1 失败尝试 + 1 成功提交；retry 事件不额外加 1
  assert.equal(r.models.mainAuxRequests, 3)
  assert.equal(r.models.dedicated, 4)
  assert.equal(r.models.totalRequests, 7)
  assert.equal(r.models.totalRequestsComplete, true)
})
