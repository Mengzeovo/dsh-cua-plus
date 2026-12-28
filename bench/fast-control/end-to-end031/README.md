# end-to-end031 整单性能采集与纯函数复算（meter）

纯本地模块，自身不发网络请求、不写文件（除 CLI/样本脚本显式输出）。所有统计都可由落盘的 `snapshot()` JSON 离线重算。

## 文件与导出
- `meter.mjs`：`createMeter(options)`、`safeId(v)`、`METER_SCHEMA_VERSION`
- `replay.mjs`：`replayMeter(recording)`（纯函数，输入 snapshot，输出摘要）、`quantile(values, q, 'linear-type7')`、`unionIntervals(points)`；CLI（打印摘要 JSON 到 stdout，可 `>` 重定向）：`node replay.mjs <recording.json>`
- `aggregate.mjs`：`summarizeArm(snapshots, opts)`、`compareArms(snapsS, snapsP, opts)`（均为纯函数；分位数 method = `linear-type7`）；CLI：
  ```bash
  node bench/fast-control/end-to-end031/aggregate.mjs --out result.json manifest.json
  ```
  `manifest.json` 形如 `{ "batchId": "...", "expectedVersion": "<commit>", "runsS": ["S/p1.json", ...], "runsP": ["P/p1.json", ...] }`（路径相对 manifest 所在目录）。

## 接线示例（供 card031 入口/驱动接入）
```js
import { createMeter } from './bench/fast-control/end-to-end031/meter.mjs'
import { isAgentLoopRequest } from '@deepseek-ai/dsh-llm' // 从宿主解析的实际包导入

const m = createMeter({
  batchId: 'batch-20261228-a',
  version: '<git-commit-sha>',          // 当前运行代码提交号
  taskId: 'card031-task-common',        // 同一道题在 S/P 间一致
  executionClass: 'real-model',         // 'real-model' | 'zero-model' | 'fixture' | 'offline-stub'
  modelBoundary: 'metered',             // 确认零模型跑完才用 'observed-zero'，且全程无逻辑请求/http/physical-send 才算 clean 0
  meta: { pairKey: 'pair-01', side: 'P', scenario: 'warm-form' }, // pairKey 必须每次样本唯一
  clock: () => performance.now(),       // 默认即 performance.now()，带单调回拨保护
  clockId: 'guest-pid-' + process.pid,  // 同一时钟域标识；不要跨进程复用同一 clockId
  // transportTapAttached 默认 false，只有真正接了 wrapFetch 才为 true；physicalTapAttached 在首次 m.physicalSend() 时自动置 true
})

// 1) 模型流中间件：统计逻辑请求、角色、finish 状态、重试安排；分片不计请求数
const disposeLlm = m.attachLlmStream(hostLlmCtx, {
  isAgentLoopRequest,                    // 可选；true -> main，false 且未给 classifyRequest -> unknown（绝不默认 aux）
  classifyRequest: (callOptions) => undefined, // 可选，返回 'main'|'aux'|'stub'|'unknown' 可覆盖
  // sessionId: targetSession.id,        // 可选：只收指定会话
})
// 2) 会话事件旁路：工具、PTC 子程序、llm/retry、llm/retry-started（按 sessionId+seq 幂等去重）
const disposeSession = m.attachSession(hostSessionCtx, targetSession)

// 3) 生命周期时点（全部用 m.mark；业务独立判据另调 setOracleVerdict）
m.mark('driver-start')                  // 驱动开始（不是用户发起！）
m.mark('task-accepted')
// 只有确有用户点击/回车起点时才标：m.mark('user-initiated')；没标则所有 userTo* 为 null，driverTo* 仍正常给出
// 通知与独立收件必须区分 basis：
// m.mark('notification', { basis: 'driver-received' })          -> 只进 notification 时点，不等于靶内收件
// m.mark('notification', { basis: 'independent-oracle' })       // 或 'target-observed' -> 计入 independentReceiptAt
m.mark('final-answer')
m.mark('cleanup-start', { stage: 'guest' })
m.mark('cleanup-end', { stage: 'guest', ok: true })
m.mark('process-release-start', { processRef: 'target' })
m.mark('process-released', { processRef: 'target' })
// m.setOracleVerdict(true)              // 仅在独立 oracle 核实三次写值/回执等之后调用；工具成功不会自动置 verified

// 4) 可信物理发送钩子（唯一能产生 actualSends 的来源；绝不能用 llm/stream 次数或 http-start 次数冒充）
// 在适配器/请求真正提交到网络发送边界的位置调用（ALS 上下文内自动带出当前逻辑请求的 requestId/role）：
// m.physicalSend({ transportId: 'send-1' })

// 5) 可选 HTTP fetch 旁路（只统计 http-start 尝试与完整读到 EOF 的响应，不算物理发送数）
// 仅当适配器实际走被包裹的 globalThis.fetch 时有效；在加载适配器前替换并确认适配器引用的是包裹后的 fetch：
// globalThis.fetch = m.wrapFetch(globalThis.fetch)

// 结束导出（深拷贝脱敏 JSON，可直接 fs.writeFileSync 落盘）
const recording = m.snapshot()
disposeLlm?.()
disposeSession?.()
```

## 口径与拒绝规则
- **实发数**：`mainActualSends` / `auxActualSends` 仅当 `physicalCoverage === 'correlated'` 才给数值，否则一律为 `null`（**绝不报假 0**）。`physical` 覆盖状态：
  - `hook-not-attached`：没有记录到任何 physical-send 钩子证据（即使有逻辑模型请求）。
  - `unattributed-present`：存在 role=unknown 的 physical-send 或无 requestId 关联的 physical-send。
  - `incomplete`：非 stub 且有分片输出的逻辑尝试缺 physical-send 记录。
  - `unverified-zero`：挂了钩子但 0 实发、同时有非 stub 逻辑尝试且非 zeroModelClean。
  - `correlated`：全部非 stub 分片尝试均有已归属 physical-send。
- **完整响应数**：`mainCompleteResponses` 仅当 `transportCoverage === 'correlated'` 才给数值（来源为 http-start/http-end 读至 EOF；HTTP >=400 读到 EOF 算完整 HTTP 响应，但不代表模型逻辑成功；同步拒绝/网络失败/取消/中途断流都不算完整响应）。
- **角色归属**：`isAgentLoopRequest` 为 true -> `main`；false 或未传且未用 `classifyRequest` 显式分类 -> `unknown`（避免把非 agent-loop 请求一律冒认为辅助请求）。`unknown` 请求存在或 physical-send 无法关联角色时，physicalCoverage 降级，不悄悄塞进 aux。
- **工具并集**：`toolUnionMs` 对重叠工具区间取并集（不是时长求和）；重复的 `tool/call` 或重复事件不重复计数。
- **时点隔离**：`user-initiated` 与 `driver-start` 严格分开。`independentReceiptAt` 只接受 `independent-oracle` 或 `target-observed` 的 notification。
- **聚合拒绝与分母**：
  - 拒绝跨 `executionClass`、跨 `batchId`、同 pairKey 跨 `taskId`（`task-mismatch`）、同侧重复 `pairKey`（`duplicate-pair-key`），以及传入 `expectedVersion` 时不匹配（`version-mismatch`）。S 与 P 若是两个不同提交的对照版本，不要传单一的 `expectedVersion`（或各自用 `summarizeArm` 校验）。
  - 正确率/分母保留所有运行（verified、failed、timeout、cancelled、denied、unknown 全计入 total）。
  - 计数类总量：任一运行该计数未知则 `sum = null`，并同时给出 `observedSum`、`unknownRuns`、`complete: false`。
  - 耗时配对差：只在 **S 和 P 共同 verified（common correct）** 的 pairKey 上计算 P50/P95 与逐对 `(P - S)` 差值的 P50/P95；缺 user t0 的样本跳过并计入 `skippedMissing`，不当 0。非共同正确样本仍保留在各自臂的 `S`/`P` 总览统计与分母中。

## 脱敏与白名单
- `meta` 仅允许以下键（其余一律丢弃，含 note/credential/prompt/model/url 等）：
  `pairKey, side, taskKind, scenario, repeat, round, warmup, sampleCase, synthetic, caseId, orderIndex, batchLabel, roleLabel`。
- 事件字段按 kind 白名单筛选；ID 类字段仅允许 `^[A-Za-z0-9._:-]{1,128}$`，不匹配则替换为 `sha256:<16hex>`。不记录 URL、headers、body、工具 arguments/result content、prompt、模型名、凭据。

## 离线测试与样本复算
```bash
node --test bench/fast-control/end-to-end031/replay.test.mjs bench/fast-control/end-to-end031/meter.test.mjs bench/fast-control/end-to-end031/adapters.test.mjs bench/fast-control/end-to-end031/transport.test.mjs bench/fast-control/end-to-end031/aggregate.test.mjs
node .scratch/v0.3.0-fast-control/evidence/15-real-card-20261228/meter/verify-samples.mjs
```

## 已知边界（未验证项）
- 本模块在本地开发宿主 `0.4.0-rc.1` 的 `LlmRuntime` 上用**离线假 adapter** 做过契约验证；**未在隔离虚拟机的 `rc.4` 上实机运行**，也未发任何真实模型请求。接入 rc.4 前需复核 `llm/stream` 中间件签名与 `isAgentLoopRequest` 行为一致。
- 若适配器内部对一次逻辑尝试自行重试 POST，或改用非全局 fetch（如自建 undici/socket），外层 `llm/stream` 与 `wrapFetch` 都可能漏看；必须依靠在真实发送点接入 `m.physicalSend()` 才能拿到可信 `mainActualSends`。未接该钩子时实发为 `null` 是设计上的诚实结果，不是 bug。
- `wrapFetch` 观察的是 fetch 调用层（HTTP 状态与 EOF），不是 TCP 包级证据；代理重传或 TLS 之下重发不可见。
