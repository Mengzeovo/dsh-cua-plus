# 05 批内接管保护（fast-control/guard）

本目录实现「受权批内最短路径」与四层让权保护。默认关闭，必须同时满足宿主配置 `fastGuardEnabled: true` 与单次任务显式 `optIn: { enabled: true, source: 'explicit-task-optin' }` 才会运行；任何守卫授权/状态不可用都拒绝执行，绝不无守卫降级。

## 公开入口与接缝

- 插件配置：`upstream/computer-use/cua-windows/src/index.ts` 的 `Config.fastGuardEnabled`（默认 `false`；`apply` 内挂载 `ctx.cuaBatchGuard` 桥与 `ctx.cuaFastGuard` 服务）。
- 任务服务：`ctx.cuaFastGuard.runTwoStep({ taskId, optIn, appHandle, windowId, steps: [step1, step2], waitBeforeSecond?, deadlineMs?, busyRetry?, agent, signal? })`。
  - 以**原 Agent**（校验 `agent.ctx` 与 `ctx.agents.list()` 身份）调用宿主 `tools.execute` 执行外层 `run_code`；程序内串行调用公开 `tools.cua` 子调用，走完整宿主 `access.run`/`inputGap`/原生管线。
- 原生守卫桥：`ctx.cuaBatchGuard`（`upstream/computer-use/cua-windows/src/batch-guard-bridge.ts`）。懒创建独立控制连接（`recentActivityWindowMs: 'off'`，串行请求队列，绝不调用 `takeWindowActivity`）。
- 原生线协议方法（`native/entry/DesktopExecutor.BatchGuard.cs`）：
  - `armBatchGuard { appHandle, windowId, durationMs }`（严格 1000–120000ms，拒绝自报 `authorized` 等多余字段；原生反查当前存活连接中唯一 `getApp` 且已观察该 `windowId` 的连接作为 `OwnerConnection`，找不到 `GUARD_TARGET_UNAUTHORIZED`，多于一个 `GUARD_TARGET_AMBIGUOUS`；前台基线由原生自测而非入参自报）。
  - `getBatchGuardStatus` / `disarmBatchGuard` / `cancelBatchGuard { guardId }`。
  - 原生控制查询均为非破坏读/租约控制，不消费模型步前活动队列。

## 四层保护位置

1. **输入来源与归属锁存（原生 `BatchGuard.cs` + `WindowInputMonitor`/`DesktopActivity` 转发）**：
   - 保护范围 = 窗口 `B` 本身或 `GA_ROOTOWNER` 属主链根窗口等于 `B`（归属对话框），且进程 PID 匹配；同 PID 无关弹窗与 A 窗口不在范围内。
   - Raw Input 外部触碰在保护范围内立即锁存 `user-takeover`（`actorKind: 'external-input'`），不靠时间窗猜 actor；`schedule-only` 不进入原生外部输入通道。
   - 其他连接的业务 `Perform` 成功后由 `AfterPerform` 锁存 `peer-agent`/`other-agent`/`agent`；本任务连接记 `self-dispatch`；本连接断开锁存 `connection-closed`。
2. **宿主工具守卫（`service.mjs`）**：窄过滤 `ctx.tools.guard`、`ctx.on('tools/pre-execute')`（每次业务动作前查 `bridge.status`）、`ctx.on('tools/result')` 记录宿主真实 `error.info.code`/`dispatched`。
   - 仅对当前任务 `outerCallId`（子调用 `rootCallId`）且 `exec.agent === t.agent`、`exec.name === 'cua'` 生效，不影响其他根调用或其他 Agent。
   - 白名单仅 `setValue`、`invoke`、`typeText`、`pressKey`；拒绝前台提升、`paste`、`scroll`、`click`、`sendKeyEvent` 与 `useSystemInput: true`；`sendKeyEvent`/`toggleMouse` 的 `direction: 'up'` 释放与只读方法永不拦截。
3. **原生 Perform 紧前最后防线（`DesktopExecutor.cs` -> `GuardPerformAsync` -> `BatchGuard.BeforePerform`）**：
   - 位置在持有 desktop `queue`、完成 `inputGap` 与 `OperationPrepare` **之后**、`await operation.Perform()` **紧前**（真正覆盖 `intent < touch < dispatch` 窗口）。
   - 核对锁存状态、`monitor-expired`、会话锁屏/未知、窗口实例令牌 `ReferenceEquals`（窗口重建检测）、前台根窗口与 arm 基线一致；命中抛 `BATCH_GUARD_STOPPED`，在副作用发生前拒绝。
   - 首次停因锁存优先保留；正常结束/异常/取消后服务在管线静止后 `disarm` 租约，绝不遗留租约。
4. **独立证据核验（`receipt-check.mjs`）**：
   - 只认可信介入账本（`delivered === true`、有限 `eventAt`、原生 `actorKind` 为 `external-input`/`agent`、窗口在 `protectedWindowIds` 内）与独立投递账本 `deliveries`（排除 `isPeer`）。
   - 校验：无送达触碰不得判 `user-takeover`；非目标触碰不得标 B 接管；首触时刻起业务副作用数必须为 0；独立副作用数必须等于报告 `businessDispatchedCount`；清理释放不得混入业务副作用；schedule-only 不算介入。
   - `guardHookCoverageOk` 检查宿主 `tools/result` 钩子覆盖，未覆盖程序内调用时降级，绝不报 `verified-completed`。

## 任务参数与终态

- `steps` 恰好 2 步；`setValue`/`invoke` 必须提供 `elementId`（每次派发前重新 `getState` 取新 `snapshotId` 并核对 `[elementId]` 在新 tree 中，不使用调用方旧 `snapshotId`）；`typeText`/`pressKey` 严格 schema 不带 `snapshotId`（宿主 `dsh-cua` 仅快照类 schema 接受 `snapshotId`）。
- 可选 `waitBeforeSecond: { containsText, timeoutMs: 50–10000, intervalMs: 20–1000 }` 条件等待；超时/中断在第 2 步业务派发前停止并标 `condition-timeout`。
- 同窗口不同标签（`otherWindowId === windowId` 或 `topologyKind === 'browser-two-tabs'`）启动前以 `SAME_WINDOW_TAB_REFUSED` 拒绝。
- `busyRetry: { maxRetries: 0–4, delayMs: 20–2000 }` 仅对 `USER_ACTIVE`/`INPUT_GAP_TIMEOUT`/`DESKTOP_QUEUE_TIMEOUT` 且明确 `dispatched: false` 的结果有界重试；已重试成功的早期 busy 不残留为终态 `input-busy`（以程序终态 `stopReason` 为准）。
- `outcome` 六类：`verified-completed`、`not-executed`、`yielded`、`needs-confirmation`、`cancelled`、`dispatched-unknown`（超时/在途取消等结果未知单列，不自动重放）。

## 离线复验命令

在 `t05` 工作树根目录用 PowerShell 执行（全部离线，不碰真实桌面/VM/模型）：

```powershell
$env:DOTNET_ROOT = Join-Path $env:LOCALAPPDATA 'Microsoft/dotnet'
$dotnet = Join-Path $env:DOTNET_ROOT 'dotnet.exe'
# 1) C# helper 与测试程序集离线构建
& $dotnet build upstream/computer-use/cua-windows/native/entry/CuaWindows.csproj --source C:\offline-nonexistent-feed --ignore-failed-sources -p:NuGetAudit=false -p:EnableWindowsTargeting=true --nologo -v:q
& $dotnet build upstream/computer-use/cua-windows/native/tests/Protocol.Tests.csproj --source C:\offline-nonexistent-feed --ignore-failed-sources -p:NuGetAudit=false --nologo -v:q
# 2) 原生便携检查（须直接运行 .exe 并设 DOTNET_ROOT）
& upstream/computer-use/cua-windows/native/.build/Protocol.Tests/bin/Debug/net10.0-windows10.0.19041/Protocol.Tests.exe
# 3) 纯 JS 策略/服务单测 + 真实 DSH 宿主组件集成测试
node --test bench/fast-control/guard/policy.test.mjs bench/fast-control/guard/service.test.mjs
node --test bench/fast-control/guard/host-integration.test.mjs
# 4) v0.2.2 冻结组件与 03 测试（只运行不改写）
node --test bench/fast-control/interference/native-components.test.mjs
node --test bench/fast-control/interference/*.test.mjs
```

说明：
- `host-integration.test.mjs` 用 Node `child_process.spawn`（`stdio` 管道 + `ELECTRON_RUN_AS_NODE=1`）启动 `DSH_NODE_EXECUTABLE`（默认 `E:/DeepseekHarness/DeepSeek Harness.exe`）运行 `host-worker.mjs`（直接在 pwsh 用 `&` 调 Electron GUI 程序会捕获不到 stdout）。worker 内用 esbuild 将本地 TS 桥接/活动监控临时打包到 `os.tmpdir()` 并将 `@deepseek-ai/*`/`zod` 映射到宿主 ASAR 模块 URL，结束后删除临时包。
- 原生线协议测试桩 `BatchGuardWireProbe.cs`（`--batch-guard-probe`）在 C# 内运行**真实的 `BatchGuard` 类**与 `guards.BeforePerform`/`AfterPerform`/`OnExternalInput`/`OnConnectionClosed`，并维护独立 `deliveries`/`interventions`/`schedules`/`vetoes` 账本与 `probe:clearLedger` 场景隔离方法；Plus 侧连接通过**真实 `NativeClient`**（经 `probe-router.mjs` stdio 多路复用）与**真实 DSH 宿主 Cordis/`ToolsService`/`NodePtcRuntime`/`PtcToolRegistry`/`installCua`/`ApplicationAccess`/`watchWindowActivity`** 通信。

## 真实红 → 绿记录（离线真实组件）

1. 原生 `BatchGuardChecks` 先行编写，初次构建因 `BatchGuard.cs` 不存在报 `CS2001`（RED），实现后离线编译 0 警告 0 错误，`Protocol.Tests.exe` 通过 **2655** 项（基线 2579 + 新增 76）。
2. 真实 DSH 宿主冒烟首次 `armBatchGuard` 返回 `PROBE_INTERNAL`（`BatchGuardSnapshot.BaselineForegroundRoot` 为 `nint`/`IntPtr`，`System.Text.Json` 默认无法序列化）——改为 `long` 后通过（RED → GREEN）。
3. 真实宿主正常两步首次 `typeText` 报 `invalid arguments: params: Unrecognized key: "snapshotId"`——改为仅对 `setValue`/`invoke` 传 `snapshotId` 后，`verified-completed`、独立投递 2=报告 2（RED → GREEN）。
4. 真实宿主全矩阵首轮 **14/17（RED）**：S4/S5 因测试辅助把 `delayedReady` 文本拼入输入框导致 `verifyContains` 过严（修正测试预期子串为 `_TWO_05`）；S8 暴露真实服务缺陷——busy 首试失败后重试成功仍被 `service.mjs` 用 `firstFailedAttempt` 判成 `input-busy`——修正为以程序终态 `program.stopReason`/未恢复步骤错误为准并补单测后，**17/17 场景、18/18 node:test 全过（GREEN）**。

## 证据边界与放行立场（重要）

- **已验证（离线）**：`provenance.kind = 'offline-real-component'` 证明原生状态机与钩子接线、Plus 桥接/服务/程序模板在真实 DSH 0.3.0-rc.4 宿主管线 + 真实 `NativeClient` + C# 探针中按预期工作；冻结文件 `WindowActivity.cs`/`OperationPrepare.cs`/`InputGap.cs` 与 v0.2.2（`e417c97`）字节一致（`native-components.test.mjs` 5/5）。
- **未验证（真实权控接缝与实机条件）**：
  1. 原生 Raw Input 真实钩子 → 编译后真实 `dsh-cua-windows.exe` helper → 真实 Win32 窗口/归属对话框的端到端链路（本工作树未在真桌面启动 helper，避免挂真实系统钩子）；
  2. 真实人类键盘/鼠标介入、真实多 Agent 并发会话、真实权限弹窗/撤销交互（`APP_ACCESS_REVOKED` 在测试中由线探针原生返回，走真实 `dsh-cua` 错误传播链，未在真实 OS 权限库撤销）；
  3. 真实模型调用 `run_code`/`tools.cua` 的消费行为（`agent/pre-step` 用宿主真实 waterfall 验证提醒生成且未被吞，但无真实模型消费）；
  4. 未挂载 `cuaPrograms.releaseInputs` 的最小测试宿主中，必要释放清理如实记 `attempted: false`（业务账本零混入已验证）；
  5. 独占 Win11 VM 验收（`verify-dsh-cua-plus`）与真实模型驱动的完整任务成功率/误让权率未测。
- **06 放行结论**：本工作树**不宣称 05 验收通过，不放行 06**。在未取得安全实机接缝证据前按末条禁用处理：`fastGuardEnabled` 保持默认 `false`，`svc` 拒绝所有快速批任务。