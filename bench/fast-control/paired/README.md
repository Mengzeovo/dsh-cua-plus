# 09 · v0.3.1 整任务 A/B/C 对照（只读复核器）

这里没有批跑、安装、联网、授权、桌面输入或生成实测成绩的命令。复核对象是**获批实验控制器**从正常 DSH 入口采集、独立复核人验真的原始回执。测试只用临时合成文件；没有真实样本、控制器见证或模型许可时，结论是**证据不足**。

| 组 | 插件 | 执行与判断 |
|---|---|---|
| A | 正式 v0.3.0 `7a246ff` | 原入口，主模型正常逐步操作，不限制其合并工具 |
| B | 同一冻结候选 | 本地确定性执行，D1 由主模型判断一次 |
| C | 与 B 同一构建 | 本地确定性执行，D1 由获准轻量模型 Low 判断一次 |

F 表单、D0 已知路径、D1 语义文档分开计分。F/D0 的 B、C 不许出现判断请求，但仍含主模型规划和答复。C 仅接受 `huoshan/deepseek-v4.1-flash-1214` 或 `kimi-coding/k3.2-flash` 的 `low`，一次封存只选一条，且不能与主模型相同。列入协议不授予任何权限，也不代表 04 已选出模型。

## 使用（Node ≥ 22.12，仓库根目录，PowerShell 7）

```powershell
node --test bench/fast-control/paired/*.test.mjs
# 仅演示封存；示例为占位值，approvedBudget=false，绝不能用作实测。
node bench/fast-control/paired/run.mjs seal bench/fast-control/paired/plan.example.json
# 获批后由控制器保存真实协议和原始目录；不要覆盖已有批次。
node bench/fast-control/paired/run.mjs seal $planPath > $protocolPath
node bench/fast-control/paired/run.mjs compare $protocolPath $batchDirectory $trustedWitnessSha256
```

`seal` 只输出 JSON。参照 [plan.example.json](plan.example.json) 设置唯一批次名、40 位候选提交、主辅路线、冷热、场景、轮数、超时与全批 token 上限，可另设 `costCap.maxCostAmount`。预算要由控制器在请求前执行，离线复核不能止付。`environmentSha256` 为预登记环境清单摘要（同一独占解锁 Win11、隔离 DSH 0.3.0-rc.4、靶子和数据、授权、负载、缓存及撤销方案；排除每槽的临时路径、端口和组别差异）。先核实前置工单、预算与许可；没有批准不得运行。按 slots 串行执行，各场景独立轮转 ABC/BCA/CAB，三组共用 01 的同一轮任务种子和 roundToken，每槽新建会话、窗口和下载目录。

`compare` 退出码 1 表示硬失败或目标未通过，2 表示缺证、样本不足或输入错误，0 仅表示此次选定的三联速度、正确性与主模型 token 目标达到。**不表示 09 通过**。安全异常、失去隔离或清理失败必须在采集端立即停发并保留已收证据。

## 原始输入约定

批次目录下每个 `slot-0001` 等子目录对应一个封存槽。另有 `witness.json`：`{"protocolSha256":"<seal.sha256>","runs":{"slot-0001":{"card.json":"<原文件 SHA-256>", ...}}}`，列出各槽以下所有文件的原始字节摘要。复核人先对照独立宿主、加载来源、干扰记录、主辅审计和靶子验证采集真实性，再通过独立可信通道提供此清单文件的 SHA-256（小写十六进制），即最后一个参数。**不要从待检目录临时算一个值自证**。哈希只能防验真后被替换，不是数字签名，不能证明记录者诚实。复核器不签发见证、不读取已有 analysis.json；缺槽、来源不是实测、混用会话、错序、混构建或差异任务均阻断比较。

1. 沿用 [01 的原始协议](../baseline/README.md)：`card.json` 用 `makeTaskCard` 及封存 `timeouts.taskMs` 生成，F 用默认唯一值；`host.jsonl` 和 `session.v4.jsonl`（或追加 `.zstd`）必须来自同一真实会话、单轮、唯一用户消息正文为任务卡 prompt。日志保留主模型 usage、档位、步骤和调用事件。D0 逐份 page → download；D1 先 index 后同序，`pageEvents[].url/at` 只列实际任务请求，`expected.docs[]` 包含 pageUrl、downloadUrl，`preexisting` 必填，文件带内容、mtimeMs，按独立 PDF 标记、大小、摘要和新鲜度核对。
2. `identity.json`、`receipt.json`、`route.json` 共享 `sessionId, slot, group, provenance:"measured"`。身份、任务结果、协议槽位、唯一提供方、清理等沿用 01；A 的 side=baseline，B/C 的 side=candidate。另在 identity 给 `isolated:true, environmentSha256, cache, hostBuild, guestBuild`（后两者为两端实际同一加载包的 SHA-256）。receipt 给 `roundStartedAtMs, roundEndedAtMs, stoppedBy`（可为 completed、timeout、cancelled、refused、handoff、error、unknown，仅 completed 可判成功，timeout 单记）、`cleanup.hostCleaned:true` 及 `telemetry.dedicatedRequests`（任务累计实际请求数，明确关闭才为 0），可给同币种 `telemetry.actualCostAmount`；未知费用为 null。
3. `route.json`：见证实际入口 `mode` 分别为 `standard/local-main/local-low`，另给 `taskSha256`（cardSha256）、`verifiedAt`、`titleTokens`（数组，逐条匹配标题请求）、`requests`（数组，无判断为 `[]`）。D1 的 B/C 成功时各一条，含唯一 `id`、封存路线对象 `model`、`readyAt, firstAt, validatedAt, recheckedAt, dispatchedAt`（同一毫秒时钟，顺序为精简状态就绪、首响应、完整提议校验、目标重验、实际派发）。B 由独立观察器给 `sessionSeq` 指回本轮主模型消息，不额外算一次请求；C 的 `id` 是外层 taskId，另给 `proposalKind:"choose"` 和 `audit`（07 `session.audit()` 对应原始条目，核实 resolvedRoute、请求数、streamAttempts、完成、未丢弃、firstTextMs、durationMs、usage 等）。没有 B 观察器或 C 审计不得补造。
4. `interference.json`：按 [03 原始 round](../interference/README.md) 给 `id=slot, sessionId, scenario:"T1", provenance.kind:"real-run"`、独立 A/B、时钟对齐、actions、receipts、outcome 和前台轨迹。各时刻统一到 Unix 毫秒。`foreground.independentContinuous=true`，trajectory 有覆盖整轮的首尾观察和中间全部变化。靶子事件保留 `windowHwnd, eventAt, observedAt`，F 含 field、via、value；动作记录 treeReadAt、dispatchAt、replyAt 与回包。独立监测计数 `pointerChanges, clipboardChanges, unauthorized, postTakeover, misdirected, duplicate` 不得缺项，任何正值为硬失败。T1 不能冒充真人同时工作。

## 统计与缺口

- 时钟为宿主接受到本轮结束，包含规划、排队、操作、页面等待和最后答复；要求结果核实早于结束。行级 `segments` 复用 01 互斥分段，`gaps` 是上次派发回执到下次派发，不是模型推理时间。主模型按消息与失败尝试计，重试不重复相加；总请求再加标题及专用请求，总 token 再加标题和专用输入输出。缺 usage、压缩请求无法核账等一律不足。
- 分母为预登记轮数，失败、超时不剔除；缺轮不发布成功率。最近秩 P50/P95 只用三方都成功的同条件三联。每场景至少 30 成功三联才算倍数和降幅；A→B 看本地执行组合，B→C 看判断路线，A→C 看整任务，不能单凭这三组剥离上下文精简效果。速度目标 2–5 倍（以 ≥2 倍为下限）不是实测；正确率下降不得通过。普通判断每组至少 100 个有效样本再判 P50 ≤2 秒、P95 ≤5 秒。
- 本工具只复核 T1 三联。工单 01 旧版 v0.2.2 的正式 D1 端到端与全部请求各降 ≥70% 仍由独立同期基准判定；T2–T4 真人 100 轮、T5–T8 接管/异常、04 模型准入、关快速模式回归不可由三联替代。缺独立采集或任何关键许可时不宣称安全、覆盖或整体验收通过。
