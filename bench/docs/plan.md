# 计划

## 测试接口（已确认）

1. 对象接口层：MCP 连 `dsh --profile cua-mcp`，`cua_run_code` 执行固定脚本。能测单个操作耗时、各类应用的支持范围、副作用和失败码；测不到模型轮数和提示词效果。
2. 整任务层：第一层完整并优化后再引入。模型 `mycpa2/kimi-k3.1-pro`，每个用例 3 次。
3. 断言只看靶子记录的状态。

## 代表性用例

| 用例 | 靶子 | 暴露的极限 |
| --- | --- | --- |
| 1. 批量填 50 个字段 | 网页表单 / WinForms | 每步问模型和一次写程序的差距；setValue 与 typeText 的速度 |
| 2. 长列表找一项并点击 | 1000 行网页 / 资源管理器 | 控件树 2000 个上限、读树耗时、滚动借真鼠标 |
| 3. 等动态出现的按钮 | 网页（延迟 0.5–3 秒） | 程序内等待的反应延迟 |
| 4. 框架覆盖矩阵 | Win32、WinForms、WPF、UWP、Chromium | 后台点击、打字、invoke、setValue 在哪些框架失效 |
| 5. 用户同时在操作（运行前告知） | 另起进程模拟键鼠输入 | 等你停手带来的延迟和失败率 |
| 6. 截图成本 | 不同尺寸窗口 | 截图耗时和图片大小 |
| 7. 两个应用并行 | 网页 + 记事本 | 桌面操作排队对并行的影响 |
| 8. 画布拖拽 | 网页 canvas | 只能靠坐标和截图时的表现 |

## 用例状态（2026-12-17 上午）

| 用例 | 文件 | 状态 |
| --- | --- | --- |
| 1 批量填字段 | `cases/01-form-fill.test.mjs` | 有解锁基线 |
| 2 长列表 | `cases/02-long-list.test.mjs` | 有解锁基线 |
| 3 动态按钮 | `cases/03-dynamic-button.test.mjs` | 有解锁基线 |
| 4 框架矩阵（Chromium、WinForms 两种 DPI、WPF） | `cases/04-framework-matrix.test.mjs` | 有解锁基线；UWP（计算器）待加 |
| 5 用户同时在操作 | `cases/05-user-active.test.mjs` | 有解锁基线；约 27 秒，会模拟系统鼠标输入，默认跳过，告知用户后设置 `DSH_CUA_ALLOW_INPUT=1` 运行 |
| 6 截图成本 | `cases/06-screenshot-cost.test.mjs` | 有解锁基线；内容复杂的窗口待加 |
| 7 两个连接并行 | `cases/07-parallel-apps.test.mjs` | 有解锁基线（共用 home / 分开 home） |
| 8 坐标拖拽 | `cases/08-coordinate-drag.test.mjs` | 有解锁基线；网页 canvas 版待加 |

## 指标（初稿）

总耗时、单操作耗时 p50/p95、成功率、副作用次数（指针被移、前台切换、剪贴板被改）、失败码分布；第二层再加模型轮数和 token。

## 第二轮优化计划（v0.2.0，2026-12-18）

推进原则：**一次一处、先剖析实测再改代码、保持与 DSH 原版协议语义完全一致**；不引入会阻碍后续优化（截图、多窗口并发、Layer 2 模型基准）或大幅抬高 `upstream` 同步成本的侵入式改动。

### P0-1：大控件树读树提速（主测用例 2，已完成）

- **目标问题**：1000 / 3000 行列表读树在宿主机需 1.48 / 4.65 秒、测试机需 2.53 / 7.48 秒。
- **实测根因定位**（Phase 1 只读剖析推翻初始猜测）：3000 行 7428 ms 中 **98.7%（7331 ms）来自 `TreeScope.Element` 配合 `TreeWalker.GetFirstChild / GetNextSibling` 的逐节点跨进程 RPC**（12,049 次 × ~0.61 ms）；`GetRuntimeId` 仅占 0.3%（21.6 ms）、`Ax Timer` 仅占 0.5%（34.6 ms，批量预取后降至 0.0 ms），因此保留 `Dispatchers.cs` 不动。
- **收敛落地实现**（`AccessibilityTreeRead.cs`、`Accessibility.cs`、`WindowNotifications.cs`）：
  1. **三档读取策略**：`maxElements <= 32 || maxDepth <= 1` 保持 `ElementWalker`（保小探针可逐节点取消、不拉大树缓存且严格保持 `Truncated`）；`maxDepth == 2` 用 `Element | Children`；其余走 `Element | Subtree` 一次性批量预取并纳入 `RuntimeIdProperty` 缓存（缺失回退实时 RPC），保留 `BoundingRectangleProperty` 缓存供 `ObservedCenter` 动画使用。
  2. **双层安全回退与订阅顺序**：`Subtree` / `Children` 预取遇瞬态异常（`ElementNotAvailableException` / `COMException` / `InvalidOperationException`）且窗口仍存活时自动透明回退 `ElementWalker`（绝不屏蔽窗口消失、`OperationCanceledException`、`AX_TIMEOUT` 或 CLR `OutOfMemoryException`）；节点级 `CachedChildren` 不可用时就地回退活节点遍历不丢兄弟节点；`showDiff: true` 先完成 `notifications.Begin(plainRoot, ...)` 再拉子树缓存，不漏窗口期事件。
  3. **消除热路径 LINQ**：`Read()` 与 `FormatRuntimeId`（`WindowNotifications.Id` 统一委托）均去除每节点 LINQ 临时分配。
- **验收状态**：`Protocol.Tests.csproj` 全通过；测试机用例 2 三轮 ABBA（100/1000/3000 行读树提速 **5.5× / 13.4× / 12.4×**）与全量 8 用例 23/23 全绿（详见 `bench/docs/findings.md`）。

### P0-2：`showDiff` 空通知 O(1) 快路径与交替模式复核（主测用例 3，已完成）

- **目标问题**：
  1. `Accessibility.State` 在 `showDiff: true` 且 `Notices.Length == 0`（无任何 UIA 通知）时，仍先完整执行 `AccessibilityTreeRead.Walk` 再整棵丢弃返回 `"No UIA notifications received."`，即使经过 P0-1 提速，3000 行大页空读仍需 ~641 ms、小页面需 ~39 ms；
  2. 历史记录（`7d404c9`）中普通读与 `showDiff: true` 交替调用 25 轮有 3 轮丢事件，需校准 `harness/probe-diff-rounds.mjs`（同步 `confirm-${round}`）复现并判断是否需调整监听生命周期。
- **收敛落地实现**（`DiffFastPath.cs`、`Accessibility.cs`、`AccessibilityTreeRead.cs`、`NotificationBuffer.cs`、`Windows.cs`）：
  1. **六门禁 + 滚动保护 O(1) 快路径**：在 `DiffFastPath.TryReuseBaseline` 统一封装前置短路门禁，仅当同时满足全部条件时跳过整树遍历、签发新 `snapshotId`、只读复用 `previous.Elements` 并返回 `NotificationBatch.EmptyMessage`：
     - `showDiff == true` 且 `batch` 非空（`comparable == true`，同窗口与同读取参数、`LastSnapshot == previous.Id`）且 `batch.Notices` 非空引用、`Length == 0`（溢出 `Notices == null` 绝不误走快路径）；
     - `previous != null`、上一快照 `Complete == true`（未截断、无不可读节点）、作用域与单窗一致且持有真实 depth-0 `RootRuntimeId`（由 `AccessibilityTreeRead.Walk` 在 `Retain` 折叠过滤前采集，避免无保留根节点误抓子节点）；
     - 窗口几何 `WindowMetrics`（宽、高、DPI）一致，且自上次快照以来未发生滚动（单调递增 `WindowState.ScrollGeneration` 未变且不在 `WasScrolledWithin()` 500 ms 平滑滚动稳态窗内）；
     - 延迟核验 `target.IsCurrent` 确认窗口仍在，并做轻量 UIA 根探活 `plainRoot.GetRuntimeId()` 校验身份未变（根消失或缺失 ID 照常抛 `STALE_SNAPSHOT`，取消/`AX_TIMEOUT`/致命异常穿透，瞬态 COM/InvalidOperation 保守回退完整遍历）；
     - 命中快路径后仍照常执行 `after` 几何复核、`DesktopSession.RequireInteractive()`、`Windows.DescribeAll(...)` 与最终 `context.Check()`，再更新 `app.Snapshots[selected]` 与 `notifications.LastSnapshot`。
  2. **交替模式复核结论（克制不猜测改动）**：校准 `harness/probe-diff-rounds.mjs` 并在测试机（Edge `159.0.4402.55`，与宿主机同版本）覆盖 `plus-p0-1` 与原版 `native` 跑满 **7 组压力场景共 430 轮**（含 50ms 短延迟、变化中途 toggle、关闭 `--force-renderer-accessibility`、遮挡窗口、每轮 10 次连续 `Stop`/`Begin` 共 2000 次 Subtree 拆装、1000 行大页、`toggle + invoke(confirm)`），结果 **430/430 全过，0 丢事件、0 树停滞**。因无法复现红测，严格保持 `WindowNotifications.Stop()` 原语义不动（避免监听泄漏/悬挂），保留校准后的 `harness/probe-diff-rounds.mjs` 与新增大树专项验证 `harness/probe-diff-fastpath.mjs` 纳入回归。
- **验收状态**：`Protocol.Tests.csproj` 全通过；大列表空 `showDiff` 压平至 **9–10 ms**（3000 行较 P0-1 快 **71×**、较原版快 **~800×**），3 秒紧循环零事件饥饿、CPU 有界；用例 3 三轮 ABBA（`500/3000ms diff` 读树提速 **7.9× / 6.9×**、反应降 **52% / 33%**）与全量 8 用例 23/23 全绿（详见 `bench/docs/findings.md`）。

### 后续待排项（P0-1 / P0-2 验收后再启动）

- P1-1：截图复用 D3D11 设备 + `FrameArrived` 事件驱动取帧（用例 6）；
- P1-2：多窗口纯后台并发调度与锁拆分（用例 7）；
- P2：补齐 UWP、复杂内容截图、网页 `<canvas>` 拖拽用例；
- Layer 2：引入 `mycpa2/kimi-k3.1-pro` 跑整任务层对照基准。