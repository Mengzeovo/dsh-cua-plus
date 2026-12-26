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
