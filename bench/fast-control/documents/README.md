# 08 三文档：能力检测与独立回执

**未开放浏览器执行。** Windows 提供方报告 `browser: false`；现有保护没有经验证的后台浏览器导航和下载写入点。`fast-control/documents/index.mjs` 的 `checkDocumentTask({kind, windowA, windowB})` 是同步、无 I/O 的拒绝检测。宿主应传入当前获准的顶层窗口 ID 字符串，而非进程名、标签标识或标题。D0/D1 同窗返回 `SAME_WINDOW`，身份缺失返回 `WINDOW_IDENTITY_UNKNOWN`，不同窗也只返回 `BROWSER_BACKGROUND_UNSUPPORTED`。三份均未开始。此检测不验证调用者的授权，不接受路径、脚本、前台回退或模型开关。

## 本机离线回归

```sh
node --test bench/fast-control/documents/*.test.mjs
```

只在测试进程访问基线靶子的 `127.0.0.1` 随机端口，用合成请求和真实临时文件校验判据；不启动浏览器、不操作桌面、也不发模型请求。测试中的请求和写入不是用户下载实现，不得作为 DSH 或 A/B/C 实测。

## 隔离控制器可用的靶子接口（不随插件打包）

- `target.mjs` 的 `await startDocumentRound({ kind, roundToken?, faultMode?, signal?, timeoutMs? })` 复用 `startDocSite` 和 `makeTaskCard`。返回的 `card` 是副本，含本轮独立下载目录和三项清单。默认使用 UUID；配对时只传预登记标记。总时限默认 15 秒、最高 60 秒。每轮须在 `finally` 中 `await run.close()`，关闭回环服务并清理本次创建的目录；目录已替换会拒绝删除，须停止下一轮。
- 靶子只观察，不执行。D0 每份先 `await run.observePage()` 核对页面请求；`page-observed` **不是派发许可**。在外部受权动作可能已发出时调用 `await run.observeDownload()`；结果为 `awaiting-page` 才能进入下一份。`receipts-verified` 仅表示三份文件和页面回执匹配。D1 的 `observePage()` 核对混排索引后以 `SEMANTIC_HANDOFF` 停止，不推断答案。
- 调用方把接管、另存为、登录等通知转换为 `AbortController.abort("TAKEOVER" | "SAVE_AS" | "LOGIN" | "MODAL" | "REVOKED" | "WINDOW_CHANGED")`，其他取消原因一律脱敏为 `CANCELLED`。等待间隔 25 ms，无自动重试；停后不接受晚到结果。`documents` 逐份报告 `verified`、`unknown`（可能已发）、`not-dispatched` 或 `not-started`。`observations` 与 `returnedBytes` 只计靶子检查次数及所查事件 JSON/文件字节，不是 UI 树传输或模型用量。
- `run.receipt()` 返回最后已核实前缀的独立副本，尚未核实则为 `null`。`receipts.mjs` 的 `verifyDocumentReceipts(card, receipt)` 可复核完整三份：要求本轮空目录初态、D1 索引、逐项页面和下载请求、时间次序、唯一文件名与 PDF 内容、格式、大小和哈希；复用基线 `judgeDownloads`。输入须来自独立可信的控制器，不能仅凭自报的任务卡或请求记录证明用户操作。

尚缺受权浏览器后台动作与窗口保护、独立临时浏览器配置、真实 UI 控件及模态事件、07 合格决策和整任务证据。靶子不识别真实桌面活动，不替代 05/06，不能凭这些测试放行 08/09。

## 11 H · 纯内存回放预登记（基线 9ba84d8）

只验最终独立回执与模型判断接口，不启用浏览器、不建站、不写 PDF。BASE 的 `checkDocumentTask` 只拒绝，D0、D1 均无等价可执行前测；不报告加速比。
D0 按已知路径逐份核对；D1 从合成索引核对 3 份，第二份须在相似文号（尾缀 B）和 TXT 干扰中做一次选择，关闭时交回。使用基线任务卡、独立事件与 PDF 1.4 字节逐份复核。双顶层窗口仅 B 有行动，同窗、新窗身份变化、错误文号、内容损坏、重复、第二份结果未知、另存为、登录、接管、语义误选及交回均须停止，不重复。
计量顺序：D0、D1 各 1 次预热后，各 5 次固定标记独立回放；其后反例逐一 1 次，全部保留，不剔除失败。报告本机回放 wallMs（含回放事件、返回 PDF 构造及本地模拟判断；不含预期任务卡生成），观察次数及 UTF-8 JSON 事件/候选与 PDF 原始字节，合成派发数、模拟请求及请求/响应字节、模拟判断等待；无页面睡眠。规划、汇报、实机、真实模型等待及整任务时延均未测。此为功能证据，小样本非性能结论。

### 无网络的专项入口

```sh
node --test bench/fast-control/documents/documents.test.mjs bench/fast-control/documents/receipts.test.mjs bench/fast-control/documents/replay.test.mjs
node bench/fast-control/documents/measure.mjs
```

`replay.mjs` 导出 `await replayDocuments({kind, roundToken, judge})`。D0 不使用模型，D1 缺省在索引交回；仅 `judge: "synthetic"` 使用 `../model-route/kimi-replay.mjs` 的本地替身。走真实判断接口和锁定适配器，授权、传输与回答均为合成，显式在宿主侧精简上下文。输出 `capability` 为原入口拒绝结果，`stage` 仅描述回放。`verifyDocumentReceipts(run.card, run.receipt)` 可独立复核；`documents` 区分已核实、未派发、派发后未知及未开始。回放内 PDF 来自基线构造器，页面地址和时间戳仅作数据。

`measure.mjs` 向标准输出写 JSON。`warmup` 为预热，`rows` 为 10 条正常和 15 条停止样本，`summary` 正常组时间取最近秩，预期不符时退出非零。`receiptVerified` 只指三份完整回执；`ok` 指符合预期，不能把预期停止计入下载成功。`returnedBytes` 计本次新增观察 JSON 和 PDF，前缀复核重用的内存不重复计；`requestBytes` / `responseBytes` 为合成 POST 正文和 SSE 字节。`judgeMs` 包含合成会话建立至关闭，已计入 `wallMs`。无文件样本只重放超时终态，不模拟真实等待。
