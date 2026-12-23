# 01 基线：同一任务测出时间花在哪里（F / D0 / D1）

本目录对应 v0.3.0 工单 `01-task-baseline`，只交付**冻结任务卡、预登记封存协议、分段计时与请求/工具计数、独立结果判读、证据充分性门禁与同条件对照方法**，不优化产品、不修改既有驱动或配置。所有命令默认使用 Node 24 内置模块（`node:test`、`node:zlib`、`node:http`），无外部 npm 依赖。

> **实测与回放严格分离**：本分支提交时不包含任何 `provenance: "measured"` 成绩。`self-check` 与单元测试生成的是 `provenance: "replay"` 回放样本（含真实本地 loopback HTTP 下载落盘的合成站点测试），只用于验证计时、判读、故障与清理链路；任何把回放样本送入 `measured` 汇总或同期对照的调用都会直接报错拒绝。

## 1. 公开测试接缝（对应规格 Testing Decisions A）

按规格 **Testing Decisions A：真实宿主整任务** 层，测试只针对已批准的公开边界，不绑定内部私有函数、提示词模板字符串细节或线程实现：

1. **正常用户任务入口**：在隔离 `DSH_HOME` 内通过 `dsh --profile <隔离profile> --json "<完整任务提示词>"`（`@deepseek-ai/dsh-headless` 一次性 Agent 驱动）提交完整任务卡；Agent 自己决定规划与工具调用，脚本**不模拟用户输入**、不限制旧版每步只能点一下。
2. **宿主持久会话输出**：`<DSH_HOME>/sessions/.../session.v4.jsonl.zstd`（支持多帧追加压缩）或 `.jsonl`，以及 `--json` 的 NDJSON（`host.jsonl`）。两者同时存在时交叉核对 `sessionId` 与结束 `reason.kind`。
3. **靶子自身独立回执**：
   - F：既有 `Fixture.cs` WinForms 靶子 stdout 事件流（`TextChanged` 字段值、`Click` 累计次数）与终值 `state`；
   - D：本轮临时下载目录内真实文件字节 + 本地测试站记录的请求 URL 日志；
   - 两者都绝不采用模型最终自述文本充当正确性证据。
4. **环境/提供方身份回执**：隔离安装清单与文件 SHA-256、CLI `--version`、进程采样中的辅助程序路径与 `--shared-server` 数、会话内 `getCapabilities` 回执（`systemInput` / `sessionLocked`）以及会话内实际模型路由（`message.source.provider/model`）。

## 2. 文件清单与职责

| 文件 | 职责 |
| --- | --- |
| `tasks.mjs` | F / D0 / D1 固定任务卡模板、本轮 `roundToken` 实例化、期望值与失败样本清单、`templateSha256` 与 `cardSha256` 完整性哈希 |
| `protocol.mjs` | 固定 DSH `0.3.0-rc.4` 与 Plus v0.2.2（`e417c971cffff76ce776121b6bb4977cb0375591`）预登记、配对交替顺序、分母/有效性/成本上限/09 复跑规则、封存与哈希校验 |
| `extract.mjs` | 多帧 zstd 逐帧精确解码、session-v4 与 `--json` 事件解析、请求/重试/用量/状态读取大小/动作计数、互斥分段计时 |
| `pdf.mjs` | 自包含最小 PDF 1.4 字节构造（含精确 `DOCID` / `ROUND` 标记）、格式与标记读取 |
| `judge.mjs` | F 与 D 独立结果判读（纯函数，不读盘/联网）、证据充分性核对与 token 上限核对 |
| `compare.mjs` | 最近秩分位数、失败保留在分母的完成率/时延汇总、同协议同实测来源的同期对照与退化单列 |
| `fixtures.mjs` | 本地 loopback 文档测试站（含相似干扰文号与非 PDF 入口、故障模式）、下载目录快照、WinForms 靶子包装 |
| `run.mjs` | CLI 入口：`seal`、`analyze`、`compare`、`self-check`、`lab-run` |

## 3. 离线命令（日常桌面可安全运行，不动窗口、不联网外网、不调模型）

以下均在仓库工作树根执行（Windows PowerShell）：

```powershell
# 1) 运行全部基线测试（Node 内置 test runner）
node --test bench/fast-control/baseline/*.test.mjs

# 2) 离线小样本自检：覆盖 F 通过/重复点击、D0 通过/旧文件/错号、D1 通过/超时
#    输出目录必须尚不存在；全部结果标 provenance=replay，并实测验证 measured 汇总会拒绝它们
node bench/fast-control/baseline/run.mjs self-check --out $env:TEMP\v30-baseline-selfcheck-01

# 3) 预登记并封存协议（默认拒绝覆盖已存在的 protocol.json；seal 前必须先定模型、样本量和成本上限）
node bench/fast-control/baseline/run.mjs seal --provider <提供方ID> --model <模型ID> --effort <low|high等> `
  --pairs 2 --max-tokens 200000 --out $env:TEMP\v30-baseline-proto

# 4) 离线分析单个证据目录（写 analysis.json，不联网）
node bench/fast-control/baseline/run.mjs analyze --protocol <protoDir>\protocol.json --run <runDir>

# 5) 单侧基线汇总（仅接受 provenance=measured 且协议哈希一致的 run）
node bench/fast-control/baseline/run.mjs compare --protocol <protoDir>\protocol.json --baseline <runDir1> --baseline <runDir2>

# 6) 双侧同期对照（须协议预登记 candidateCommit；09 须重跑同期两侧，不能直接套用 01 旧成绩）
node bench/fast-control/baseline/run.mjs compare --protocol <protoDir>\protocol.json `
  --baseline <b1> --baseline <b2> --candidate <c1> --candidate <c2>
```

### 单个证据目录（runDir）文件约定

- `card.json`：本轮实例化任务卡（含 `cardSha256` 与 `templateSha256`）。
- `receipt.json`：独立回执，至少含 `provenance`（`measured` 或 `replay`）、`cleanup`、`stoppedBy`（`null` / `"timeout"` / `"cancelled"` 等）、F 的 `title/state/events` 或 D 的 `files/preexisting/pageEvents`（落盘为 JSON 时文件字节字段可为 base64，`snapshotDownloadDir` 程序内直接给 `Buffer`）。
- `identity.json`：`side`（`baseline`/`candidate`）、`dshVersion`、`plusVersion`、`plusCommit`、`provider`（`entryId`、`uniqueServer`、`helperPath` 与 `expectedHelperPath`、`systemInput`、`sessionLocked`、`windowsProviderCount`）和 `model`（`provider`/`model`/`reasoningEffort`）。
- 会话日志：`session.v4.jsonl.zstd` 或 `session.v4.jsonl`（缺失时即使有 `host.jsonl` 也会因 `session_log_present=false` 判为证据不足）。

## 4. 计时、计数与判读口径（严格对齐规格 D）

### 分段计时（不重复相加、不偷剔除）
- **端到端 `endToEndMs`**：`turn/start.time`（宿主接受同一任务）→ 最后一个 `turn/end.time`（给出回合终态）。缺 `turn/end` 时 `endToEndMs = null`（未正常完成），另报 `observedWallMs`（至最后事件的观察时长）与外部驱动给出的 `externalWallMs`（外部起止兜底另列，不混进 `endToEndMs`）。
- **首响应与完整指令**：每个 `(turn, step)` 单列 `firstResponseMs`（步骤开始→全步骤最早流块时间，含首次失败尝试的流块，另给 `firstCommittedResponseMs`）与 `completeInstructionMs`（步骤开始→最终提交消息 finish chunk 时间，缺 finish 退 block-end 再退消息提交时间并标 `completeBasis`；无提交消息记 `null` 且 `incomplete: true`）。**不拿 `step/end` 当模型段终点**，因为 rc.4 的 `step/end` 在工具执行之后才发出。
- **互斥分段**：在 `[startMs, endMs]` 内先对各类区间分别求并集（嵌套的 `run_code` 与其内部 `ptc-dispatch` 不会重复计时），再按优先级 `approval > model > tool` 相减，剩余为 `otherOrUnattributedMs`（首轮前调度、步骤间隙、未单独埋点区间等）。恒等式 `modelMs + toolMs + approvalMs + otherOrUnattributedMs = sumMs = endToEndMs`。原始区间重叠量单列 `overlapMsObserved` 作非加性参考。
- **未知不补数**：页面等待在 rc.4 会话日志中没有独立区间标记 → `pageWaitMs: null`（说明其包含在 tool/其他段内，绝不用复盘里的 844 秒或 47 秒补齐）。未闭合工具数与未提交步骤数单列 `unclosed`。

### 请求与 CUA 计数
- **主模型**：`responses`（提交的 `assistant/message` 数）、`failedAttempts`（`assistant/attempt` 数）、`totalAttempts = responses + failedAttempts`、`retries`（`llm/retry` 数）。同一请求内的流式分片绝不另算一轮。token usage 按 DSH 自身 `addUsage` 口径把失败尝试与提交消息一起累加；任一尝试缺 usage 则 `usageComplete=false`。
- **辅助模型**：单列 `session/title-llm-request`（标题）与 `compaction/start`（上下文压缩开始）计数。**专用模型**：会话日志本身不记录未接入路由遥测的插件内部模型调用 → `models.dedicated = null` 且 `totalRequestsComplete = false`，绝不把未知冒充 0。
- **CUA 调用**：合并直接 `tool/call`（`name="cua"`）与 `tool/ptc-dispatch`（`name="cua"`）统计，分类为状态读 `statusReads`、截图 `screenshots`（二者合计 `reads`）、动作 `actions`（含方法细分 `actionMethods`）、权限/其他 `other`，满足 `reads + actions + other = calls`。状态/截图返回文本字节记 `statusReadTextBytes`（若缺回执则不完整记 null 并给下界 `statusReadTextBytesLowerBound`）。
- **`--json` 局限**：`dsh --json` 事件无时间戳且字符串上限 8KB（带 `truncated:true`），所以单独喂 `--json` 时 `timingsAvailable=false`、所有时长为 `null`、截断读取精确字节为 `null` 只给下界，主模型 `responses` 也记 `null`（因为纯工具调用消息不产 `text` 行）。

### 独立结果判读
- **F**：`receipt.title === card.windowTitle`（排除旧轮窗口），每个目标字段终值与期望精确相等 **且** 存在该值的 `TextChanged` 靶子事件（防止预置 state 造假），且按钮 `Click` 事件数恰为 1 并与计数状态一致。重复确认、0 次确认、错值、旧标题全部失败。
- **D**：从 PDF 字节中精确解析 `DOCID` 与 `ROUND` 标记（不靠文件名），要求 3 个期望文号各恰好 1 个带本轮标记的文件，SHA-256 与字节大小等于本地站点清单，具备 `%PDF-` 头与 `%%EOF` 尾，`mtimeMs` 为轮内新写且非 `preexisting` 未动旧文件；目录中除 3 份命中文件与系统隐藏文件外无多余文件（旧轮残留、`(1).pdf` 副本、干扰文档全部判唯一性失败）；无 `.crdownload` 等半截文件；测试站 `pageEvents` 证明每个目标页面或下载 URL 在轮内被真实请求（缺 `pageEvents` 时 `page_visited=null` 并判不通过）。
- **证据充分性**：核对协议封存哈希、任务卡哈希与模板匹配、`session_log_present`、DSH `0.3.0-rc.4`、Plus 精确提交（基线另核 `0.2.2`）、`cua-plus-windows` 提供方、唯一辅助进程与路径一致、`systemInput===false`、`sessionLocked===false`、单提供方、主模型与推理档位一致、会话内模型来源与预登记一致、清理完成。任一不满足 → `validity = "evidence_insufficient"`。结果判读失败但证据充分 → `invalid_result` / `timeout` / `cancelled`，**留在分母中**。

### 汇总与对照
- 分位数用标准**最近秩**（排序后第 `ceil(p·n)` 个，偶数样本不对中间两值取平均），不预取整。
- 汇总先报 `started`、`taskSuccessCount`、`invalidResult`、`timeouts`、`cancelled`、`evidenceInsufficient` 与 `completionRate = taskSuccessCount / started`，再报成功轮时延中位数；失败不剔除出分母也不混进成功时延。
- 同期对照只接受同一封存协议哈希、同一 `measured` 来源的两侧运行；按 F、D0、D1 分别给出双方成功对端到端中位数降幅 `1 - 候选/旧版` 与模型往返（完整指令时延）降幅。分母为 0 或缺对照 → 降幅与 `endToEndMeets70` 均为 `null`（不可判定）。`advisoryVerdict` 把 ≥70% 降幅、成功率不降低和最低建议样本对数（默认 30 对）合起来给 `通过/未通过/证据不足`；安全列在本基线中恒标 `证据不足`（留给 03/05/09），退化场景单列 `degraded`，不取场景平均值掩盖。

## 5. 实验室真实基线运行（须另行获批，不在本任务自动执行）

前置硬约束（对应规格 E 与 `verify-dsh-cua-plus`）：
- 只在专用独占、已登录解锁的 Win11 测试机 **`DSH-CUA-WIN11`** 上串行运行；日常桌面严禁运行 `lab-run`（代码内硬编码 `COMPUTERNAME` 门禁，在任何目录创建与子进程启动之前检查）。
- 测试机预装并核验为 **DSH `0.3.0-rc.4`**；Plus 必须来自发布提交 **`e417c971cffff76ce776121b6bb4977cb0375591`**（v0.2.2）的干净导出构建。由于仓库既有 `plus.mjs` 的 `buildPlus` 白名单不含该提交且本工单禁止改既有文件，`lab-run` 接收 `--plus-dir` 指向已离线构建好的 Plus 目录，并要求目录内有 `build-manifest.json`：
  ```json
  { "backendRevision": "e417c971cffff76ce776121b6bb4977cb0375591", "files": { "lib/windows.js": "<sha256>", "native/bin/win-x64/dsh-cua-windows.exe": "<sha256>", "cordis.patch.yml": "<sha256>" } }
  ```
  `lab-run` 会逐文件复算 SHA-256，任何不符在运行前即拒绝。
- 正式或 pilot 批次均须先 `seal` 协议并显式给出 `--max-tokens`（或 `--max-cost`）成本上限；建议正式样本量（每场景 30 对）与真实模型费用获批后才可执行，协议中 `approvedBudget` 如实记录。
- `lab-run` 三道前置门禁依次检查：① 显式 `--i-accept-lab-run`；② `COMPUTERNAME=DSH-CUA-WIN11`；③ 环境未设 `DSH_CUA_ALLOW_INPUT` / `DSH_CUA_ALLOW_LOCKED`。任何一关不过立即非零退出且不创建任何目录。
- 门禁过后在全新隔离 `work-root` 与全新 `DSH_HOME` 中：起本轮专属靶子（F 用 `Fixture.cs` WinForms，D 用本地 loopback 站点与专属空下载目录）→ 写 `card.json` → 组隔离 profile（`dsh-base` + `dsh-headless` + 本地 CUA bundle + 白名单会话授权插件 + `dsh-cua-plus`）→ 离线安装并 `--dump-config` 核验 → 走正常 `--profile ... --json` 一次性任务入口提交完整提示词 → 记录授权问答（`grants.json`）、进程采样、CLI 版本与会话 `getCapabilities` 回执 → 写 `receipt.json` / `identity.json` 并立即离线分析。

```powershell
node bench/fast-control/baseline/run.mjs lab-run --protocol <protoDir>\protocol.json --scenario D1 `
  --work-root <全新的本批目录> --install-root 'E:\DeepseekHarness' --plus-dir <v0.2.2隔离构建目录> `
  --slot slot-0001 --round 1 --i-accept-lab-run
```

## 6. 本任务实际验证范围与剩余真实阻塞

**已离线验证（本机日常桌面，无窗口、无模型费用、无外网）**：
- 全部 20 项 Node 内置测试通过，覆盖封存防篡改、F/D 正负例与负例矩阵、多帧 zstd 解码、重试与流式用量、嵌套区间互斥计时、`--json` 截断/无时间戳降级、最近秩分位数、同期对照门禁、真实本地 HTTP 站点下载与判读、CLI 门禁零副作用拒绝与 `self-check` 小样本复跑。
- 额外用本机真实多帧追加压缩的 `session.v4.jsonl.zstd`（1.1 万余行、577 个步骤）人工 sanity check：正确解出全部步骤与 token 用量，互斥分段 `sumMs === endToEndMs`。
- 本机历史会话与既有回归测试仅作只读核验，不作为 01 基线成绩。

**尚未验证 / 真实剩余阻塞（交回主代理与负责人决策）**：
1. **未执行任何 `provenance=measured` 实测**：本任务未获 VM 实机与模型费用授权，也未启动 VM 或真实模型。01 的「实机封存旧版成绩」目前只有方法与离线自检，无 measured 成绩。
2. **`lab-run` 端到端实机未首跑**：隔离 profile 的离线 pnpm link 安装（依赖测试机本地 pnpm store 已有所需包）、白名单 `userQuestions` 授权插件与 Plus v0.2.2 `build-manifest.json` 实机构建，需要在获准的 `DSH-CUA-WIN11` 实验窗口内做一次小样本 pilot 首跑核对。若实验机离线 store 缺包，须先按仓库 `plus.mjs` 的离线缓存准备流程预置，不得联网临时拉取。
3. **F 实机回执未弹窗实测**：本机为日常桌面，未启动 WinForms 窗口；F 判读以 `Fixture.cs` 既有事件契约的合成回执测试覆盖，实机窗口回执需在实验 VM 验证。
4. **页面等待与专用模型时延细分**：rc.4 会话日志本身无独立页面加载区间标记，也无未接入路由插件的内部专用模型调用记录，本基线按规格如实记 `null`（未知）；09/07 若需精确专用模型计数与费用，须由后续模型路由工单提供遥测并与本协议核对。
