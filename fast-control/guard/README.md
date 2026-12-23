# 05 批内接管保护（fast-control/guard）

本目录实现「受权批内最短两步路径」的离线组件验证与四层让权保护。**生产提供方硬禁用**：05 末项要求安全未证明时保持禁用，故 `apply` 不读取 `fastGuardEnabled` 决定是否放行，而固定挂载 `enabled: false, nativeBridge: null`（`productionFastGuardInstallOptions()`）；禁用安装不注册任何 `tools.guard`、`tools/pre-execute`、`tools/result` 钩子或监听，不安装原生守卫桥，不创建连接，对普通用户原 CUA 管线零副作用，`cuaFastGuard.runTwoStep` 一律明确拒绝（`FAST_GUARD_DISABLED`）。只有隔离无桌面组件测试可显式 `installFastControlGuard(ctx, { enabled: true, nativeBridge })` 构造入口，且仍需单次任务 `optIn: { enabled: true, source: 'explicit-task-optin' }`。

## 公开入口与接缝

- 插件配置：`upstream/computer-use/cua-windows/src/index.ts` 的 `Config.fastGuardEnabled`（Schema 默认 `false` 保留兼容；即使设为 `true`，`apply` 仍只挂禁用服务且返回拒绝）。生产不挂载 `installBatchGuardBridge`，普通 CUA 不经过守卫桥。
- 隔离组件测试入口：`installFastControlGuard(ctx, { enabled: true, nativeBridge, provenanceKind: 'offline-real-component' }).runTwoStep({ taskId, optIn, appHandle, windowId, steps: [step1, step2], waitBeforeSecond?, deadlineMs?, busyRetry?, agent, signal? })`。
  - 以**原 Agent**（校验 `agent.ctx` 与 `ctx.agents.list()` 身份）调用宿主 `tools.execute` 执行外层 `run_code`；程序内串行调用公开 `tools.cua` 子调用，走完整宿主 `access.run`/`inputGap`/原生管线。
- 原生守卫桥（仅隔离测试显式构造）：`upstream/computer-use/cua-windows/src/batch-guard-bridge.ts` 的 `installBatchGuardBridge`。懒创建独立控制连接（`recentActivityWindowMs: 'off'`，串行队列，绝不调用 `takeWindowActivity`）。
- 原生线协议方法（`native/entry/DesktopExecutor.BatchGuard.cs`）：`armBatchGuard { appHandle, windowId, durationMs }`（1000–120000ms，拒绝多余字段；反查唯一已授权且已观察该窗口的连接，否则 `GUARD_TARGET_UNAUTHORIZED`/`GUARD_TARGET_AMBIGUOUS`）、`getBatchGuardStatus`/`disarmBatchGuard`/`cancelBatchGuard { guardId }`。
- 原生普通路径零额外副作用：见下方「生产原生构建级硬关闭」；未定义测试常量时 `DesktopExecutor`、`DesktopActivity`、`WindowInputMonitor` 剥离 `#if` 块后的源码与 v0.2.2 基线 `c93a15f` **逐字符一致**（测试强制断言）。

## 生产原生构建级硬关闭（task-24）

- **测试专用编译常量 `CUA_BATCH_GUARD_HARNESS`**：只在离线测试工程 `Protocol.Tests.csproj` 的 `<DefineConstants>` 中定义；生产 `CuaWindows.csproj` 不含 `DefineConstants`，`scripts/build.mjs` 原生发布也不传任何自定义常量。**没有请求字段、插件配置项或进程环境变量可开启它**（文件内无 `GetEnvironmentVariable` 旁路）。
- **生产二进制剔除内容**：未定义该常量时，`BatchGuard.cs`（整个状态机类与 `armBatchGuard` 参数文案）、`DesktopExecutor.BatchGuard.cs`（整个接线文件，含 `ConcurrentDictionary<Guid, ClientState> clients` 额外连接跟踪表、守卫租约管理、`GuardPerformAsync`）以及 `DesktopExecutor` 中的 4 个控制方法分派分支、`Connect`/`ReleaseConnection` 额外连接跟踪、`DesktopActivity`/`WindowInputMonitor` 的 `GuardInputSink` 字段与转发全部在编译期移除。
- **运行时硬拒绝行为**：生产 `DesktopExecutor.Execute` 不再有 `armBatchGuard`、`getBatchGuardStatus`、`disarmBatchGuard`、`cancelBatchGuard` 分支，这些请求名按原 v0.2.2 未知原生方法路径同步抛 `NativeFailure("UNSUPPORTED", "Unknown native CUA operation")`（且不会进入任何守卫状态或额外连接表）。
- **离线回归证据（`bench/fast-control/guard/native-production-disabled.test.mjs`）**：自动离线构建生产 `CuaWindows.csproj` 并扫描真实 `dsh-cua-windows.exe` 二进制，断言上述 4 个方法名、`BatchGuard`、`GuardInputSink` 在 UTF-8 元数据与 UTF-16 字符串堆中**全部不存在**（同时对照常规 `pressKey`/`getState` 必须存在，且注入字符串自证检测器非恒真），并断言剥离常量块后的生产源码与 `c93a15f` 完全一致。实测红→绿：临时以 `-p:DefineConstants=CUA_BATCH_GUARD_HARNESS` 构建时二进制含上述字符串（RED，证明测试能抓住端点暴露），正常构建后全部消失（GREEN）。

## 四层保护位置（隔离 harness 逻辑）

1. **输入来源与归属锁存（原生 `BatchGuard.cs`）**：保护范围 = B 或 `GA_ROOTOWNER` 根属主等于 B 且 PID 匹配；外部 Raw Input 触碰锁存 `user-takeover`；其他连接业务 `Perform` 成功后 `AfterPerform` 锁存 `peer-agent`/`other-agent`；本连接断开锁存 `connection-closed`。
2. **宿主工具守卫（`service.mjs`，仅显式 enabled 时注册）**：窄过滤 `tools.guard`、`tools/pre-execute`（业务前查 `bridge.status`）、`tools/result` 账本；仅作用于本任务 `outerCallId`、`exec.agent === t.agent` 且 `exec.name === 'cua'` 的调用。白名单仅 `setValue`、`invoke`、`typeText`、`pressKey`；释放方向 `up` 与只读方法不拦截；拒绝系统输入升级与非白名单方法。
3. **原生 Perform 紧前最后防线（`GuardPerformAsync` -> `BatchGuard.BeforePerform`）**：在 `inputGap` 与 `OperationPrepare` 之后、`operation.Perform()` 紧前核对锁存、`monitor-expired`、锁屏/未知、窗口实例 `ReferenceEquals`、前台根窗口等于基线；命中抛 `BATCH_GUARD_STOPPED`。租约用后即 `disarm`。
4. **独立证据核验（`receipt-check.mjs`）**：核对真实送达介入账本与独立投递账本；线探针事件时间戳经 `NextStamp()` 保证严格单调，避免同毫秒时间戳把步骤 1 自身投递误判为触碰后副作用。

## 结果证据、前台与 BUSY 重试硬约束（本轮安全收口）

- **禁止无条件校验**：`validateTaskInput` 要求每步提供非空 `verifyContains`（1–200 字），缺失/空串/空白以 `VERIFICATION_REQUIRED` 拒绝。
- **禁止旧字符串冒充本轮结果**：派发前 `freshState()` 的树若已包含 `verifyContains`，以 `VERIFICATION_PREEXISTING` 在业务派发前停止（`dispatched: false`、业务零派发、不进入第 2 步，`businessDispatchedCount=0` 时终态 `not-executed`）。成功后复查必须满足「前置树不含且后置树含」。
- **前台必须可证未变**：业务回执 `foregroundChanged` 必须严格为布尔 `false` 才能算 `lastVerifiedStepCandidate`；`true` 以 `foreground-changed`、缺失或 `null` 以 `foreground-unknown` 停止后续步骤，不拿 `null` 或缺字段当未变化。
- **BUSY 不得仅凭文本包含重试**：PtcToolRegistry 对失败子调用只透传 `Error(message)`（丢结构化 `code`），故程序内只认消息**前缀**机器码（如 `USER_ACTIVE:`），且 `USER_ACTIVE`/`INPUT_GAP_TIMEOUT`/`DESKTOP_QUEUE_TIMEOUT` 必须带原生明确未执行字样 `was not performed`（或 `ABORTED_BEFORE_DISPATCH` / 本守卫 `BATCH_GUARD_STOPPED` 事前拒绝）才标 `dispatched: false` 并允许有界 `busyRetry`。其余一切业务失败（含仅正文提到 `USER_ACTIVE`、前缀 `USER_ACTIVE` 但无未发证明、超时/IO/连接错误、未知错误）一律记 `dispatched: null` 结果未知、**禁止补发**，终态 `dispatched-unknown` 且不列入 `notExecutedSteps`。
- **持有型/复合输入**：`pressKey` 组合修饰键、多字符 `typeText` 等无法证明每个可中断点安全的路径在生产中**不开放**（生产整体硬禁用）；隔离测试仅作组件离线验证，不外推实机安全。
- `steps` 恰好 2 步；`setValue`/`invoke` 每次派发前重读 `snapshotId` 并核对 `[elementId]` 在新树中；同窗口标签（`otherWindowId === windowId` 或 `topologyKind: 'browser-two-tabs'`）以 `SAME_WINDOW_TAB_REFUSED` 拒绝。
- `outcome` 六类：`verified-completed`、`not-executed`、`yielded`、`needs-confirmation`、`cancelled`、`dispatched-unknown`。

## 最短离线复跑指令（PowerShell，t05 工作树根目录）

全部离线：不启动 VM、不碰真实桌面/Raw Input 钩子、不发真实模型请求。缺 `DSH_NODE_EXECUTABLE` 或 `DSH_INSTALL_DIR` 时真实宿主集成测试自动 skip（不会从默认环境拉起 DSH 或真实设备）。不要在本任务中运行 `bench/cases/*.test.mjs`（v0.2.2 既有实机桌面用例，可能拉起 Edge）。

```powershell
$env:DOTNET_ROOT = Join-Path $env:LOCALAPPDATA 'Microsoft/dotnet'   # 若已在 PATH 且未装此处，可改用 PATH dotnet
$dotnet = Join-Path $env:DOTNET_ROOT 'dotnet.exe'
& $dotnet build upstream/computer-use/cua-windows/native/entry/CuaWindows.csproj --source C:\offline-nonexistent-feed --ignore-failed-sources -p:NuGetAudit=false -p:EnableWindowsTargeting=true --nologo -v:q
& $dotnet build upstream/computer-use/cua-windows/native/tests/Protocol.Tests.csproj --source C:\offline-nonexistent-feed --ignore-failed-sources -p:NuGetAudit=false --nologo -v:q
& upstream/computer-use/cua-windows/native/.build/Protocol.Tests/bin/Debug/net10.0-windows10.0.19041/Protocol.Tests.exe   # 须保持当前 shell 已设 DOTNET_ROOT；期望 2655 项
node bench/fast-control/guard/verify-ts-build.mjs                  # 实际打包 TS 插件入口并 node --check，期望 tsBuildOk=true
node --test bench/fast-control/guard/*.test.mjs                    # 有 DSH 环境锚点期望 36 项（15 单测 + 3 原生生产硬关闭 + 17 场景/18 宿主测试）；无锚点跳过宿主集成 1 项
node --test bench/fast-control/interference/*.test.mjs             # 03 离线回归 + 冻结组件核验，期望 63 项
```

## 依赖解析与测试机制说明

- **去本地绝对路径**：`host-worker.mjs` 与测试不硬编码 DSH 安装路径、Electron 路径或主仓路径。DSH 包与 Electron 只取自环境变量 `DSH_INSTALL_DIR`（校验 `@deepseek-ai/dsh` 包名）与 `DSH_NODE_EXECUTABLE`/`DSH_ELECTRON_EXECUTABLE`；`dotnet` 取 `DOTNET_ROOT`/`LOCALAPPDATA` 既有 SDK（无则回退 PATH `dotnet`）；`esbuild` 依次尝试 `T05_ESBUILD_BASE`、本工作树 `package.json` 依赖、由 `git rev-parse --path-format=absolute --git-common-dir` 推导的共享检出 `node_modules`（只读 `createRequire` 解析，严禁联网安装）。临时 esbuild 产物目录用完在 `finally` 删除。
- 必须用 Node `child_process.spawn` + `ELECTRON_RUN_AS_NODE=1` 启动 Electron（pwsh `&` 直接调 GUI 子系统程序会丢 stdout）。worker 用 esbuild 打包本地 TS 桥到 `os.tmpdir()`，`@deepseek-ai/*`/`zod` 映射到宿主 ASAR 模块。
- C# 线探针 `BatchGuardWireProbe.cs`（`--batch-guard-probe`）**只编译在测试程序集 `Protocol.Tests` 中**（`CuaWindows.csproj` 不编译 `tests/` 目录），在生产原生构建中无任何探针入口。探针在进程内运行真实 `BatchGuard` 类并维护独立账本（`probe:clearLedger` 同步清空模拟窗口文本），Plus 侧经真实 `NativeClient`、真实 DSH `ToolsService`/`NodePtcRuntime`/`installCua` 等通信；`helperPath` 用不存在的 `Z:/offline-unused-helper.exe`，连接全部走探针通道，绝不启动真实 helper。**探针不是生产可用组件，也不提供真实桌面驱动能力。**

## 真实红 → 绿记录

1. 前任初版：原生 `BatchGuardChecks` 先行失败 `CS2001` 后实现转绿（`Protocol.Tests` 由 2579 增至 **2655** 项）；宿主冒烟修复 `IntPtr` 序列化、`snapshotId` schema 与 busy 残留 `input-busy` 后，初版 **17/17 场景**通过。
2. 本轮收尾红 → 绿：新增 6 项直接安全约束测试先行失败（旧树已有 `verifyContains` 判成功、缺 `foregroundChanged`/`null` 判成功并放行第 2 步、`USER_ACTIVE` 无未发证明重试 5 次、正文提到 `USER_ACTIVE` 重试 4 次、空 `verifyContains` 被接受），实现后纯 Node 单测 **15/15** 转绿。另在真实宿主复跑中抓出探针同毫秒时钟碰撞导致 S5 `BUSINESS_SIDE_EFFECT_AT_OR_AFTER_TOUCH` 误报，改为严格单调事件时间戳后 **17/17 场景、18/18 node:test** 通过。
3. 本轮原生收口：生产 `dsh-cua-windows.exe` 曾无条件含 `armBatchGuard` 等分派并在 `Connect` 收集 `clients` 连接表；改为 `CUA_BATCH_GUARD_HARNESS` 测试常量编译隔离后，临时加常量构建二进制**含**全部端点/类型/汇字符串（RED，同时确认该配置 0 错误编译），正常生产构建后全部**不含**且测试 3/3 通过（GREEN）。

## 证据边界、剩余阻塞与审查遗留（不放行 06）

- **已验证（离线 `offline-real-component`）**：`Protocol.Tests.exe` **2655** 项通过；guard 单测 15 项、真实 DSH 0.3.0-rc.4 宿主 + 真实 `NativeClient` + C# 探针 **17/17 场景（18/18 测试）**通过；03 离线回归（含冻结文件与 `e417c97` 字节一致性 `native-components` 检查）**63/63** 通过；TS 插件入口经既有 esbuild 实际打包 0 警告且语法校验通过。
- **未验证 / 剩余阻塞（含原生权限未验说明）**：
  - 生产原生 `DesktopExecutor` 的守卫接线（`ArmBatchGuard` 内 `WindowState.RequireControl()` 真实窗口控制授权检查、`clients` 授权连接反查、`BeforePerform` 真实 Win32 前台与窗口实例钩子）已在生产二进制中编译移除；这些原生权限检查**未在真实 helper 进程与真实 OS 应用授权库上验证过**。测试中的 `armBatchGuard` 来自探针的模拟 `ObservedWindows` 集合与 `APP_ACCESS_REVOKED` 注入，只证明 `BatchGuard` 状态机与 TS/宿主拒绝链路，**不证明真实原生窗口授权/撤权端到端成立**。
  - 真实 Raw Input 钩子 → 发布后的真实 `dsh-cua-windows.exe` → 真实 Win32 窗口/归属对话框端到端链路未启动验证；真实人类硬件介入、真实多 Agent 并发会话、真实模型驱动 `run_code` 消费均未测；最小测试宿主未挂 `cuaPrograms.releaseInputs` 时必要释放仅记 `attempted: false`；未在独占 Win11 VM 做 `verify-dsh-cua-plus` 验收。
- **留给后续审查的问题（按负责人要求不在本轮扩大范围）**：
  1. `tools/result` 钩子覆盖目前只核对业务调用被观测数量与报告一致（`guardHookCoverageOk`），未逐条绑定子调用 `callId` 顺序与 `steps[].attempts` 的一一映射；
  2. `condition-timeout`/`input-busy` 在已执行第 1 步后固定归为 `needs-confirmation`，是否细分用户可见恢复指引留后续规格审查；
  3. `DesktopExecutor` 内的 harness 接线块仅做编译验证（临时符号构建 0 错误），运行时离线测试直接验证的是 `BatchGuard` 状态机（经 `BatchGuardChecks` 与 `BatchGuardWireProbe`），若未来获准启用生产路径须重新评审并补原生执行测试；
  4. `pressKey` 非空 `modifiers` 尚未在 `sanitizeStepParams` 单独拒绝（生产整体禁用已兜底，隔离入口仍须注意）。
- **06 放行结论**：**不宣称 05 验收通过，不放行 06**。生产 `apply` 硬禁用，不勾任何 05 工单验收项。
