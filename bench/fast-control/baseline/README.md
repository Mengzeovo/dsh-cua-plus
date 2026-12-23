# 01 基线：同一任务测出时间花在哪里（F / D0 / D1）

本目录对应 v0.3.0 工单 `01-task-baseline`，交付**固定任务卡、预登记封存协议、真实会话日志计时/计数提取、独立结果判读、证据充分性门禁、同条件对照与可交既有实验控制器的无副作用任务包契约**。不修改既有驱动或配置，不优化产品，**不在本模块内直接发起实机调用、安装、授权或自动脚本**。

> **实测与回放严格分离**：本仓库提交不含任何 `provenance: "measured"` 成绩。`self-check` 与单元测试只用现场合成的会话事件、压缩日志与本地 loopback 测试站生成 `provenance: "replay"` 样本（不读取任何个人/本机历史会话）；任何把回放样本送入 `measured` 汇总或同期对照的调用都会报错拒绝。

## 1. 公开测试接缝（对应规格 Testing Decisions A）

1. **正常用户任务入口**（由既有获批实验控制器执行）：在隔离 `DSH_HOME` 中向宿主提交 `makeTaskCard` 生成的完整任务提示词；Agent 自己规划与调用工具，本模块脚本不模拟用户输入、不限制旧版一步一次模型。
2. **宿主持久会话输出**：本轮新起隔离 `DSH_HOME` 下的 `session.v4.jsonl.zstd`（支持多帧追加压缩）或 `session.v4.jsonl`，以及**必需的** `--json` NDJSON（`host.jsonl`）。两者必须同时提供并通过 `sessionId` 与结束 `reason.kind` 的 `crossCheck`（`crossCheck.ok === true`），且 `measured` 回执的 `sessionId` 必须等于该日志 `sessionId`，否则证据不足。预登记指定 `model.reasoningEffort` 时，会话日志 `request/header` 观测到的 `observedEfforts` 必须非空且全部等于指定档位（不接受空数组或混入其他档位）。`compare` 只接受 runDir 内自包含的日志文件，不读外部任意路径。
3. **靶子自身独立回执**：F 取 `Fixture.cs` WinForms 靶子 stdout 事件（`TextChanged`、`Click`）与终值；D 取本轮临时下载目录真实文件字节与本地测试站请求日志；均不采用模型自述文本。
4. **环境与身份回执**：控制器提供的 `identity.json`（DSH 版本、Plus 精确提交、唯一辅助进程路径与数量、`systemInput`、`sessionLocked`、模型信息）与会话内 `message.source.provider/model` 交叉核对。

## 2. 安全边界：任务包交付控制器，本模块零实机发起

原 `lab-run` 中的直接构建安装、宽权限 spawn、按名称包含的自动授权、原始配置落盘等未验证路径与辅助脚本**已全部移除**（`run.mjs` 不导入 `node:child_process`，不含安装/授权代码，源码静态测试已锁定）。

- **`prepare-package`（无副作用任务包生成）**：只在尚不存在的新输出目录写**唯一一个纯数据 JSON** `task-package.json`，不启动进程、不联网、不安装、不申请授权。
  - 内容：场景/轮次/`side`（按 `--slot` 从封存协议 `slots` 查得，或直接 `--scenario`）、本轮 `roundToken`、封存协议哈希 `protocolSha256`、环境要求（`DSH-CUA-WIN11` 机器要求说明、DSH `0.3.0-rc.4`、Plus `0.2.2`/`e417c971...` 或候选提交、`cua-plus-windows`、`systemInput=false`、`sessionLocked=false`）、模型与档位、超时、冷热策略、预算规则（明确由控制器强制执行）、按 `slot` 封存的 `taskSeed`/`roundToken`/`pairKey`/`positionInPair` 生成的绑定参数（`--round-token` 若给必须等于 slot 封存值）、`dynamicBindings` 与 `receiptContract` 回执契约、当前未接入控制器的缺口说明。
- **`lab-run`（保留子命令名，恒零副作用拒绝）**：在解析参数或做任何文件操作之前直接抛出并退出非零，提示改用 `prepare-package`。测试验证即使伪造 `COMPUTERNAME=DSH-CUA-WIN11` 和 `--i-accept-lab-run` 也不会创建任何目录或文件。
- **可复用本地合成靶子**：`fixtures.mjs` 的 `startDocSite`（loopback 本地 HTTP 站点，含 `…B` 相似干扰文号与 TXT 干扰入口及故障模式）、`snapshotDownloadDir` / `snapshotPreexisting`、`startWinFormsTarget`（包装既有 `Fixture.cs` 驱动，仅由获批控制器在 VM 内显式调用）均保留。

### 控制器回执契约要点（`receiptContract`）

交回的 `runDir` 必须包含：`card.json`、`receipt.json`、`identity.json`、`session.v4.jsonl.zstd`（或 `session.v4.jsonl`）和必需的 `host.jsonl`：

- `receipt.json`：`provenance`（`measured`/`replay`）、`sessionId`（`measured` 必填，必须等于本轮持久会话日志与 `host.jsonl` 一致的 `sessionId`）、**控制器执行时记录且不可由 analyze 代填的** `protocolSha256`、`slot`、`pairKey`、`positionInPair`（后三者与 `round` 必须严格匹配协议 `slots` 中同一条目，且 `slot.side === identity.side`）、`cardSha256`（等于本轮实际任务卡）、有限 `roundStartedAtMs`、`stoppedBy`；F 给 `title/state/events`（只认**先填后点一次、点后无覆盖**）；D 给 `preexisting`、`files`、`pageEvents`（缺 `roundStartedAtMs`、缺 `round` 或任一 `pageEvents.at` 非有限都判 `evidence_insufficient`，绝不兜底 0/1）。
- **清理必须核实剩余项**：`cleanup.cleaned === true` **且** `cleanup.remaining` 为显式空数组 `[]`；漏给 `remaining` 或非空都判 `evidence_insufficient`。
- **专用模型/总请求遥测**：可选 `receipt.telemetry.dedicatedRequests`（非负整数，须来自真实模型路由遥测；仅在控制器核实专用路线关闭时填 `0`）。未提供时 `models.dedicated = null`、`totalRequestsComplete = false`，绝不把未知当 `0`。
- **禁止输入**：`analysis.json`（派生产物）与任何个人/历史会话日志。`analyze` 和 `compare` **从不读取已有 `analysis.json`**，每次从原始回执与原始日志重新复算（测试会把 `analysis.json` 写成损坏文本或伪造全绿 measured 数据，验证结果不受影响）。

## 3. 计时、计数与判读口径

### 分段计时（毫秒 ms）
- **端到端 `endToEndMs`**：首个对应 `turn/start.time`（宿主接受任务）→ 同一 `turn` 的 `turn/end.time`；**缺对应 `turn/end` 或 `turn/start` 恒为 `null`**（即使外部给了 `roundEndedAtMs` 也不兜底），外部起止只另报 `externalWallMs`。
- **每步时延**：`firstResponseMs`（含首次失败尝试流块）/`firstCommittedResponseMs` 与 `completeInstructionMs`（步骤开始→finish chunk，退 block-end / 消息提交并标 `completeBasis`；未提交记 `null`）。失败/未完成步若已有 `attempt` 的 finish/流块时刻，记 `knownModelMs` 并计入 `modelSpan` 与互斥 `segments.modelMs`（run 另给 `knownModelMsList`），不丢失败步已知模型耗时，也不拿 `step/end` 伪造完整指令时延。
- **互斥分段**：`[startMs, endMs]` 内各类先取区间并集，再按 `approval > model > tool` 相减，余下为 `otherOrUnattributedMs`；恒等 `modelMs + toolMs + approvalMs + otherOrUnattributedMs = sumMs = endToEndMs`。嵌套 `run_code` 与其内部 `ptc-dispatch` 不重复相加。页面等待无独立日志标记 → `pageWaitMs = null`，绝不用 844s/47s 补齐。

### 请求次数（次/轮，与毫秒严格分开）
- **主模型**：`responses`（`assistant/message` 提交数）与 `failedAttempts`（`assistant/attempt` 失败尝试数）→ `totalAttempts = responses + failedAttempts`；`retries`（`llm/retry` 次数）单独列出，**不叠加到 `totalAttempts`**（失败尝试本身即已发出请求，重试次数再加一次会重复计数）。同一请求的流式分片不另算一轮；token usage 累加尝试与提交并标 `usageComplete`。
- **辅助模型**：已知请求计 `titleRequests`（`session/title-llm-request`）；`compactionStarts` 单列不混加（开始标记不等于一次已完成的模型调用）。
- **`models.mainAuxRequests`** = `totalAttempts + titleRequests`（主辅已知合计请求次数，含失败尝试，不重复计重试）。专用模型未知时 `models.totalRequests = null` 且 `totalRequestsComplete = false`；提供 `dedicatedRequests` 遥测后 `totalRequests = mainAuxRequests + dedicatedRequests` 且 `totalRequestsComplete = true`。
- **CUA 计数**：合并 `name="cua"` 的直接工具调用与 PTC 派发，分 `statusReads` / `screenshots`（合 `reads`）/ `actions`（含 `actionMethods`）/ `other`，满足 `reads+actions+other=calls`；状态返回文本字节完整时给精确值，截断/缺失只给下界。
- **`--json` 单独输入**：无时间戳且 8KB 截断，所有时延、主模型请求数与精确字节记 `null`。

### 同期对照比较规则（修正项 1）
- 先拒绝：非 `measured` 样本、`receipt.protocolSha256` 与封存协议哈希不符、缺 `slot`/`pairKey`/`positionInPair`、slot 不属于封存预登记或 slot/轮次/pairKey/位置与协议不符、同对两侧 `taskBindingSha256`（`tasks.mjs#taskBindingHash`）/任务卡参数绑定不一致、**重复轮**（同场景同 `round` 或重复 `slot`，以及非正整数 `round` 或矛盾 `pairKey`）、**混侧**（`--baseline` 中出现 `side=candidate` 或反之）、**混修订**（任一侧 `plusCommit` 不等于该侧封存提交）、**无效配对**（同一场景两侧轮次集合不一致、缺对侧轮或多余轮）。
- 在轮次严格 1:1 配对后，取**双方成功对**（两侧 `taskSuccess` 且 `endToEndMs` 有限）：
  - 端到端时延中位数与降幅（`endToEndReduction`，ms）；
  - 每轮完整指令时延合计的中位数（`modelInstructionMs`，ms）单列；
  - **每个配对成功轮主辅合计请求次数**（`mainAuxRequests`，单位 `次/轮`）的中位数与降幅 `mainAuxReduction`，与毫秒完全分开；
  - `modelRequests.totalRequestsComplete` 要求所有双方成功对两侧 `totalRequestsComplete === true` 且主辅/总次数已知。**`requestMeets70` 与 `speed.requestReduction` 一律按总请求次数降幅 `totRed` 判定**（主辅中位数与 `mainAuxReduction` 仅单列展示）：例如 `10 → 1主+9专` 主辅降 90% 但总次数降 0%，`requestMeets70=false`、`advisoryVerdict="未通过"`。总请求不全则 `requestMeets70 = null`、`advisoryVerdict="证据不足"`。
  - 反例已测：**次数不变但延迟降低 ≥70%** 时，`requestMeets70=false`、`advisoryVerdict="未通过"`；未知遥测或某成功轮缺计数时判 `"证据不足"`。
- `advisoryVerdict` 只有同时满足：端到端降幅 ≥70%、`requestMeets70 === true`（总次数降幅 ≥70%）、`enoughPairs`（成功配对数达标）、`pairing.coverageComplete`（双方预登记轮次/slot **一个不缺**，双方都漏预登记轮也不放行）、`correctness.notLower === true`（成功率未降低/正确性无退化）才给 **`"通过"`**。比值明确不达标给 `"未通过"`，其余证据/覆盖/样本/成功率不确定给 `"证据不足"`。
- 结论分列：`speed.advisoryVerdict`（速度与请求次数建议目标）、`correctness`（成功率及 `notLower`）、`coverage`（成功对数是否达到建议最低对数，默认 30）与 `safety`（本基线恒为 `证据不足`）。最近秩分位数 `ceil(p·n)-1` 不预取整；F、D0、D1 分列，退化 `degraded` 单列。

## 4. 离线运行命令（日常桌面可安全运行，不动窗口、不联网外网、不调模型）

```powershell
node --test bench/fast-control/baseline/*.test.mjs

# 离线小样本回放自检（输出目录必须不存在）
node bench/fast-control/baseline/run.mjs self-check --out $env:TEMP\v30-baseline-selfcheck-t10

# 预登记并封存协议
node bench/fast-control/baseline/run.mjs seal --provider <P> --model <M> --effort <E> --pairs 30 --max-tokens <上限> --approved-budget --out $env:TEMP\v30-proto-example

# 生成给既有获批实验控制器的无副作用任务包（目录必须不存在；只含 task-package.json）
node bench/fast-control/baseline/run.mjs prepare-package --protocol $env:TEMP\v30-proto-t10\protocol.json `
  --slot slot-0001 --out $env:TEMP\v30-pkg-example

# 离线分析单轮（写派生产物 analysis.json）
node bench/fast-control/baseline/run.mjs analyze --protocol <protocol.json> --run <runDir>

# 基线汇总或双侧同期对照（始终复算原始文件，忽略 analysis.json）
node bench/fast-control/baseline/run.mjs compare --protocol <protocol.json> --baseline <b1> --baseline <b2> --candidate <c1> --candidate <c2>

# lab-run 恒非零拒绝且不产生任何副作用
node bench/fast-control/baseline/run.mjs lab-run
```

## 5. 诚实标出的未接入缺口

1. **未接入具体实验控制器**：`task-package.json` 只是无副作用数据契约，尚未与 `verify-dsh-cua-plus` 或实验室控制器串成自动批跑流水线；需要负责人指定既有获批控制器及其预检、Plus v0.2.2（`e417c971...`）构建清单核验、预算强制与正常宿主入口执行方式。
2. **无 measured 实测成绩**：本任务未获 VM 与模型费用授权，未启动 VM、未调模型；工单 01 实机封存基线成绩仍未产出。
3. **控制器侧待验证细节**：控制器如何将本轮隔离会话日志（`session.v4.jsonl.zstd`）导出到 runDir、如何核唯一提供方辅助路径与 `getCapabilities` 的 `systemInput/sessionLocked`、如何采集专用模型路由遥测（或证明专用路线关闭后填 `0`），均须在获批 VM 窗口内与控制器联调验证。F 的 WinForms 靶子窗口回执也需在 VM 实跑核对。
4. **未覆盖的判读变体**：`judgeForm` 返回的 `notCovered` 明确列出 F 控件延迟出现、控件重建、确认结果未知与原生另存为；这些变体本单不判通过，交后续 06/08/09 工单验证。CLI 入口使用安全的 `import.meta.url === pathToFileURL(resolve(process.argv[1])).href` 判断（兼容 Node 22.12），离线自检独立在 `self-check.mjs` 导出 `runSelfCheck(outDir)`。
