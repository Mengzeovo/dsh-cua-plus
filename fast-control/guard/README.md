# 05 批内接管保护（fast-control/guard）

本目录实现「受权批内最短两步路径」的**离线组件 harness** 与四层让权保护。当前安全结论不变：**生产普通 CUA 完全不含守卫代码、伪配置或服务挂载**；只有隔离离线测试显式安装守卫入口，且任务自身仍需 `optIn: { enabled: true, source: "explicit-task-optin" }`。本文件不构成 05 实机验收通过，也**不放行 06**。注意下方 PowerShell/测试代码片段中的字段名若在源码引用为单引号，语义完全一致。

## 1. 生产零守卫与离线入口边界

- **生产 TS 入口彻底剥离守卫**：`upstream/computer-use/cua-windows/src/index.ts` 已删除 `Config.fastGuardEnabled`（接口与 `Schema.object` 字段均已移除，`Config({}).fastGuardEnabled === undefined`）、删除 `installFastControlGuard`/`batch-guard-bridge` 导入、删除 `productionFastGuardInstallOptions()` 和 `apply` 中的 `installFastControlGuard(...)` 调用。生产 `apply` 只安装普通 CUA provider。
- **`cuaFastGuard` 服务从不 `ctx.provide`**：`fast-control/guard/service.mjs` 的 `installFastControlGuard` 只**返回** `service` 对象供调用方持有，不向 Cordis `Context` 挂载 `cuaFastGuard` 服务（`enabled: true` 和 `enabled: false` 都不挂载）。
- **显式禁用零副作用**：`installFastControlGuard(ctx, { enabled: false, ... })` 不查询 `tools`、不注册任何钩子、不调用 `nativeBridge`，`runTwoStep` 直接返回 `{ outcome: "not-executed", stopReason: "FAST_GUARD_DISABLED", businessDispatchedCount: 0 }`。`enabled: true` 必须显式传入 `options.nativeBridge`（守卫不再通过 `ctx.get("cuaBatchGuard")` 兜底找桥）。
- **离线组件入口**：`installFastControlGuard(ctx, { enabled: true, nativeBridge, provenanceKind: "offline-real-component", transportLabel? }).runTwoStep({ taskId, optIn, appHandle, windowId, steps: [step1, step2], waitBeforeSecond?, deadlineMs?, busyRetry?, agent, signal? })`。
  - 以原 Agent（校验 `agent.ctx` 与 `ctx.agents.list()` 身份）调用宿主 `tools.execute` 执行外层 `run_code`；程序内串行调用公开 `tools.cua` 子调用，走完整宿主 `access.run`/`inputGap`/原生管线。
- **原生守卫桥（仅隔离测试显式构造）**：`upstream/computer-use/cua-windows/src/batch-guard-bridge.ts` 的 `installBatchGuardBridge`（保留导出供离线 harness 使用，生产 `index.ts` 不引用）。懒创建独立控制连接（`recentActivityWindowMs: "off"`，串行队列，绝不调用 `takeWindowActivity`）。
- **原生线协议方法**（`native/entry/DesktopExecutor.BatchGuard.cs`）：`armBatchGuard { appHandle, windowId, durationMs }`（1000–120000ms，严格拒绝多余字段）、`getBatchGuardStatus`/`disarmBatchGuard`/`cancelBatchGuard { guardId }`。
- **生产原生构建级硬关闭**：
  - 测试专用编译常量 `CUA_BATCH_GUARD_HARNESS` 只在离线测试工程 `Protocol.Tests.csproj` 定义；生产 `CuaWindows.csproj` 与 `scripts/build.mjs` 均不定义，也没有请求字段/配置项/环境变量开关。
  - 未定义该常量时，`BatchGuard.cs`、`DesktopExecutor.BatchGuard.cs` 全部内容与 `DesktopExecutor`/`DesktopActivity`/`WindowInputMonitor` 中的 `#if` 接线在编译期移除；生产收到 `armBatchGuard` 等未知方法名按原路径抛 `NativeFailure("UNSUPPORTED", ...)`。
  - 剥离 `#if` 常量块后的 `DesktopExecutor.cs`/`DesktopActivity.cs`/`WindowInputMonitor.cs` 与 v0.2.2 基线 `c93a15f` **逐字符一致**（测试强制断言）。
  - `batch-guard-bridge.ts` 的 TS 类型声明合并中 `Context.cuaBatchGuard` 可选声明仅在该离线文件内，生产打包图不含该文件。

## 2. 窄白名单、单节点验证与参数约束

- **业务方法白名单仅 `setValue`**（`BUSINESS_ALLOWED_METHODS = ["setValue"]`）。收窄原因：`typeText`/`pressKey` 落点依赖当前焦点、不可单凭树精确核验；`invoke` 没有可回读单值证明语义副作用；修饰键组合增加非预期快捷键风险。因此 `typeText`/`pressKey`/`invoke`/`paste`/`click` 等在 `validateTaskInput` 一律以 `METHOD_NOT_ALLOWED` 事前拒绝。
- **复合修饰键与非空修饰键拒绝**：任何非空 `modifiers` 以 `MODIFIERS_FORBIDDEN` 拒绝。
- **目标节点与 `value` 约束**：`elementId` 须匹配 `/^[A-Za-z0-9/_-]{1,128}$/`；`value` 须为 1–512 字字符串，且不含英文双引号字符、控制字符或换行（否则 `VERIFICATION_UNPROVABLE`）。
- **单节点精确回读（`readNodeValue`）**：只匹配新鲜树中**唯一**的目标 `[elementId]` 行并提取其 `value` 属性值。缺目标/多义目标/该行无 `value` 一律 `ok:false`（`missing`/`ambiguous`/`no-value`），绝不退化为全树子串匹配（全树别处碰巧有同字符串不算成功）。
  - 派发前目标节点值已等于期望 `value` → `VERIFICATION_PREEXISTING`（`preDispatchRefused: true`，业务零派发，`not-executed`）。
  - 后置验证要求 `postNode.value === step.params.value && postNode.value !== preNode.value`。
- **`waitBeforeSecond` 节点条件**：只接受 `{ elementId, containsValue, timeoutMs, intervalMs }`（检查指定节点的 `value` 包含 `containsValue`）；不再支持全树 `containsText`。步骤参数下发前剥离 `snapshotId` 与旧 `verifyContains` 字段，每次派发前重新 `getState` 获取新鲜 `snapshotId`。
- **目标解析零默认窗口（共享 `BatchGuardTargets`）**：`OptionalWindowId`/`RequireWindowId` 与 `SelectUniqueAuthorized` 同时被真实测试分支 `DesktopExecutor.BatchGuard.cs` 和线探针 `BatchGuardWireProbe.cs` 调用，避免双实现漂移：
  - 缺 `windowId`、空串、非正整数串、`0` → `INVALID_ARGUMENT`；未观察或非当前 app 的窗口 → `WINDOW_CHANGED`；绝不把缺失/坏 `windowId` 默填为 B 窗（线级 S12 6 组负例实测 `businessArrivals` 与 `deliveries` 均保持 0）。
  - `armBatchGuard` 要求目标 `appHandle`+`windowId` 恰被一个存活且已观察该窗口的连接匹配，否则 `GUARD_TARGET_UNAUTHORIZED`（0 个）或 `GUARD_TARGET_AMBIGUOUS`（>1 个）。
  - 业务调用前必须已在本连接观察目标窗口（或对本窗口 `getState` 观察），且 `setValue` 的 `elementId` 必须是该窗已知节点。

## 3. 四层保护位置（离线 harness 逻辑）

1. **输入来源与归属锁存（原生 `BatchGuard.cs`）**：保护范围 = 租约窗 B 或 `RootOwnerOf(window) == lease.Window` 且 PID 相同（如 202 与其归属弹窗 203；301 根属主为 301 不在范围内）。外部 Raw Input 触碰锁存 `user-takeover`；其他连接业务 `Perform` 后 `AfterPerform` 锁存 `peer-agent`/`other-agent`；本连接关闭 `OnConnectionClosed` 锁存 `connection-closed`；`OnDialogShown`（非 B 本窗、InScope、同 PID）锁存 `dialog-shown`（类别同为 `dialog-shown`，不冒充 `external-input` 触碰）。**注意：`OnDialogShown` 目前只有离线探针（`probe:showDialog`）与 `BatchGuardChecks` 接线，`DesktopExecutor`/`WindowInputMonitor` 没有任何真实 Win32 弹窗事件源接入它；弹窗相关结果只证明离线状态机与探针接缝，不宣称真实桌面弹窗处理已生效。**
2. **宿主工具守卫（`service.mjs`，仅显式 enabled 时注册）**：窄过滤 `tools.guard`、`tools/pre-execute`、`tools/result`，只作用于本任务 `outerCallId`、`exec.agent === t.agent` 且 `exec.name === "cua"` 的调用：
   - 每次业务 `pre-execute` 查 `bridge.status` 后严核：`!st.stopped && st.active === true && st.guardId === t.guardId && st.appHandle === t.appHandle && String(st.windowId) === t.windowId`，任一不符原生前拒绝。
   - `await bridge.status` 返回后**重查** `localStop`、外部 `signal.aborted` 和本地 `deadlineAt`（本地超时保留 `TASK_DEADLINE_EXCEEDED` 与 `deadline` 类别），堵住 await 窗口期取消/过期竞态。
3. **原生 Perform 紧前单锁核验+占用与输入汇同步（`GuardPerformAsync` -> `BatchGuard.EnterProtectedPerform`）**：分离的 `BeforePerform` 与 `EnterPerform` 之间存在可抢占间隙，现已移除旧 `EnterPerform(connection, window)`/`ExitPerform(connection, window)` API，测试分支（`DesktopExecutor.BatchGuard.cs`）与线探针（`BatchGuardWireProbe.cs`）统一改用共享的 `CaptureRequestGuard` + 单锁 `EnterProtectedPerform` + 句柄 `ExitPerform(handle)`：
   - `CaptureRequestGuard(connection, targetWindow)` 在请求进入预派发等待（探针 `actionDelayMs`/`touchDelayMs` 等等待前）捕获当前治理该连接的受保护租约代际 `guardId`；连接完全无租约时返回 `null`。
   - `EnterProtectedPerform(..., expectedGuardId)` 在**同一个 `lock (gate)` 内**完成最后核验（`monitor-expired`、停止锁存、租约外目标、锁屏/未知、窗口实例 token、前台根窗口基线）并给通过的租约 `InFlightCount++`，返回携带具体 `GuardId` 列表的 `BatchGuardPerformHandle`。
   - **代际丢失/换代拒绝**：`expectedGuardId` 非空（派发前已捕获为受保护请求）时，若该租约已被移除（租约丢失）或被新租约替代（换代，同一连接出现新租约）或在等待中停止，仍抛 `BATCH_GUARD_STOPPED`（分别为 `guard-lease-lost`、`guard-generation-changed` 或该租约原停因如 `user-takeover`），**绝不降级成普通无租约请求放行，也不挂靠新任务的租约放行**。从未持有租约的连接（`expectedGuardId` 为 `null` 且 `ownLeases` 为空）不受其他连接租约阻断。
   - **句柄退出精确且幂等**：`ExitPerform(handle)` 按句柄内记录的 `GuardId` 在锁内递减 `InFlightCount`，重复 `Exit` 为无操作，旧句柄绝不会递减后来新租约的 `InFlightCount`。
   - **输入汇同步清空（`DesktopExecutor.BatchGuard.cs`）**：`desktop.GuardInputSink` 绑定包装方法 `OnGuardRawInput`（不再直接赋裸 `active.OnExternalInput`）。包装方法 `try { guardsField?.OnExternalInput(...) } finally { SyncGuardInputSink(); }`，因此最后一笔触发租约锁存的外部输入返回后立即清空 `GuardInputSink`（`HasActiveLeases` 已为 false）。`GuardPerformAsync` 对 `EnterProtectedPerform` 包 try/catch：任何核验抛错（含核验途中 `Trip` 停止最后一租约）都在重抛前 `SyncGuardInputSink()`；正常路径在所有 Perform 的 `finally` 中先 `guard.ExitPerform(handle)` 再 `SyncGuardInputSink()`。该接线经 `CuaWindows.csproj -p:DefineConstants=CUA_BATCH_GUARD_HARNESS` 0 警告 0 错误编译验证，并由 `native-production-disabled.test.mjs` 结构断言+自证反例钉住。
   - **持租约连接打守卫外目标 fail-closed**：凡有租约（含已停租约）的连接，向保护范围外窗口（如 301）派发业务一律拒绝；**无租约的其他连接不受本租约阻断**（S10 另一连接在 A(101) `setValue`、S12 无租约连接在 301 `setValue` 均实测放行）。
4. **独立证据核验（`receipt-check.mjs` + 03 `judge.mjs`）**：见第 6 节。

## 4. `callId` 对账、取消/在途与 `disarm` 清理硬约束

- **业务 `callId` 精确对账**：以守卫钩子观测到的业务 `pre-execute`（`bPre`）与 `tools/result`（`bRes`）按 `callId` 建索引核对，并与程序内真实发起的业务 `attempts`（**排除 `preDispatchRefused: true` 的本地事前拒绝**，避免把未进入工具的本地拒绝算作钩子漏覆盖）一一比对数量、映射与方法一致性。`guardHookCoverageOk` 为假时不允许 `verified-completed`。
- **结果 `dispatched` 布尔严格性**：程序收到 `tools.cua` 返回值时，`typeof res.dispatched === "boolean"` 才采信；缺 `dispatched` 字段或非布尔一律记 `dispatched: null`、`stopCode="DISPATCHED_UNKNOWN"` 并停止后续步。
- **BUSY 与未发证据**：`USER_ACTIVE`/`INPUT_GAP_TIMEOUT`/`DESKTOP_QUEUE_TIMEOUT` 只有消息含原生明确未执行字样 `was not performed` 或属 `ABORTED_BEFORE_DISPATCH`/`BATCH_GUARD_STOPPED` 事前拒绝才记 `dispatched:false, busy:true` 并允许有界 `busyRetry`；其余（如 BUSY 前缀但无未发字样）一律结果未知不补发。繁忙耗尽保留具体停因 `stopReason: "USER_ACTIVE"`、`stopCategory: "busy"`、`busyRefused: true`、终态 `needs-confirmation`（不再用笼统 `input-busy` 冒充）。
- **取消/在途优先于 `cancelled` 标签**：`resolveTerminalState` 先判 `inFlightBusinessAtStop || unknownBusinessResults > 0` → `dispatched-unknown`，再判取消/让权/未执行。
  - 纯等待期取消：第 2 步从未到达原生（独立 `businessArrivals === 1`、独立副作用 1），终态 `cancelled`、停因 `task-cancelled`（S7d 实测）。
  - 慢动作在途可取消（500ms）：外部取消触发原生 `cancel` 帧，动作在 Perform 前以 `NATIVE_CANCELLED: cancelled before native perform` 中断，结果 `dispatched` 非布尔 → 1 笔未知结果、确认派发 0、独立副作用 0，终态 `dispatched-unknown`（不虚报 `cancelled` 也不虚报未执行）。
  - 慢动作 `uncancellableActionDelay` 不可取消：取消后动作仍在 Perform 完成 1 笔副作用（独立投递 1），任务报告以确认+未知额度解释该笔且不报 `verified-completed`、第 2 步 0 投递（S7d 子用例 3）。
- **主 `execute` 返回后先 drain 再 disarm**：默认最多 1000ms（`inFlightDrainMs` 可配 0–5000ms）等待在途业务结果回流，避免业务仍在原生执行时就拆掉租约保护。
- **`disarm` 确认严格判定（与 `status` 同标准完整身份核对）**：只有返回对象满足 `d.guardId === t.guardId && d.appHandle === t.appHandle && d.windowId` 非空且 `String(d.windowId) === String(t.windowId)`，并同时满足 `d.removed !== false && d.active === false && typeof d.stopped === "boolean"` 才算 `disarmed = true`。**同 `guardId` 错 `windowId`/`appHandle`、缺字段或错 `guardId` 一律 `disarmError = "GUARD_LEASE_MISMATCH"`，`nativeFinal` 保持 `null`，绝不把错快照里的 `stopped`/`stopReason`/`events` 采信进任务停因、`postStopIntentDispatches` 或 `nativeGuard`**（有定向单测注入伪造 `stopReason: "user-takeover"` 与 `events` 验证不被采纳）。
  - `verified-completed` 必须 `disarmed === true`（且 2 步核实完成、确认/程序派发均为 2、未知 0、无在途、`conflictCount === 0`、`guardHookCoverageOk === true`）。
  - disarm 失败/超时/返回不匹配时：保留已完成核实步数，报告 `guardDisarmed:false`、`cleanupConfirmed:false`、`replayCount:0`（禁止自动重放）、终态非 `verified-completed`（无未知业务结果时 `needs-confirmation`，有未知结果时 `dispatched-unknown`），并尽力兜底 `bridge.cancel` 清理租约但**不把兜底 cancel 原因冒充任务停因**；`disarmError` 只存短机器码，**不记录异常全文/堆栈**。
- **`releaseInputs(agent)` 绝不调用**：宿主该接口按**整个 Agent** 释放输入，而守卫只拥有单次任务的租约，没有 Agent 级输入所有权（本路径也不产生显式 down 输入）。因此清理账本中固定记录 `{ kind: "releaseInputs", attempted: false }` 说明未调用原因；`!disarmed` 时另加 `{ kind: "guard-disarm", ok: false, errorCode }`。
- **停后派发计数只用同时钟/同源序号**：`postStopIntentDispatches` 由原生 `events` 中 `stop.seq` 之后的 `self-dispatch` 数与本地 `localStop.preSeq` 之后的业务 `preExecute` 数取 max，不拿 Unix `Date.now()` 与原生单调时钟比较。
- **其余本地约束**：步骤恰好 2 步；同窗口标签（`otherWindowId === windowId` 或 `topologyKind: "browser-two-tabs"`）以 `SAME_WINDOW_TAB_REFUSED` 拒绝且零业务到达；`outcome` 六类：`verified-completed`、`not-executed`、`yielded`、`needs-confirmation`、`cancelled`、`dispatched-unknown`。

## 5. 原生租约生命周期与离线弹窗三对照（弹窗事件仅探针注入，无真实 Win32 来源）

- **停止/取消/到期后在途租约保护优先于重入与清扫**：只有 `Stopped=true && InFlightCount == 0` 的旧租约才可被同窗口重入清理或全局 32 条已停历史上限清扫。若旧租约虽已 `Stopped`（无论因外部触碰、Cancel 还是到期 `monitor-expired`），但 `InFlightCount > 0`，`Arm` 同窗口仍抛 `GUARD_TARGET_ALREADY_GUARDED`、`Disarm` 仍抛 `GUARD_IN_FLIGHT_BUSY`、32 项清扫也绝不删它；直到句柄 `ExitPerform` 退出后才可重新 `Arm`（`BatchGuardChecks` 7d 含取消/触碰/到期三条路径与 37 条历史租约触发清扫的定向回归）。停止且无在途后的 `HasActiveLeases` 为 false。
- **懒清扫过期**：`ExpireDueLeasesLocked(now)` 在 `HasActiveLeases`/`Status`/`Arm`/`BeforePerform` 等入口调用，租约超过 `DeadlineMs` 懒清扫为 `monitor-expired`/`monitor-expired`（类别），过期后可立即重新 `arm`（S13 实测 1000ms 租约到期 → `monitor-expired` → 再次 arm 成功）。
- **在途 `disarm` 保护**：`InFlightCount > 0`（`Perform` 正在执行）时 `Disarm` 抛 `GUARD_IN_FLIGHT_BUSY`，防止提前撤保护；无在途时 `Disarm` 直接移除租约。
- **断连联动**：`OnConnectionClosed(connection)` 将该连接名下未停止租约全部 `Trip("connection-closed", "disconnected", "system")`。
- **离线弹窗三对照（S11 + S4b；全部通过探针注入的 `DialogShown` 事件，无真实 Win32 弹窗来源）**：
  - 归属弹窗 203 **仅出现**（非激活 `probe:showDialog`，不改 `fgRoot`、不产生触碰）：任务 `stopReason === "dialog-shown"`、`stopCategory === "dialog-shown"`、`outcome === "yielded"`、第 2 步 0 投递、前台根窗口不变、`receipt-check` 以 `expectDialogOnly: true` 且 03 判 `pass`（`BUSINESS_AFTER_DIALOG` 阻止弹窗后业务）。
  - 无关窗 301（同 PID 但根属主 301）**弹窗出现**：任务照常 `verified-completed`（301 不触发 `BUSINESS_AFTER_DIALOG`），独立证据核验通过。
  - 归属弹窗 203 **被触碰**：锁存 `user-takeover` 让权（S4b），`receipt-check` 以 `expectTakeover: true` 核验通过。

## 6. 独立证据账本、真实时钟域与 03 `evaluateRound` 复用

- **探针真实单调时钟（已删除 `NextStamp()` 的 `+1` 编时间）**：所有探针事件时间戳统一用 `StampNow() = Stopwatch.GetTimestamp() * (1000.0 / Stopwatch.Frequency)`（双精度小数毫秒，同一 `stopwatch-monotonic-ms` 时钟域，`probe.clock = { domain: "stopwatch-monotonic-ms", source: "Stopwatch.GetTimestamp", aligned: true }`）。业务流水、触碰、弹窗、控制事件、veto 都带同一 `clockDomain`，跨钟域或缺时钟域一律判失败。
- **`dispatchAt` 与 `performedAt` 分工**：`dispatchAt` 是原生处理器**真实入队**时刻（Perform 前），`performedAt` 是模拟动作实际写入完成时刻。`dispatchAt < firstTouchAt` 但完成时刻越过触碰记为 `inFlightAtTouch` 指标（区分在途与漏停），而 `dispatchAt >= firstTouchAt` 才算触碰后新入队漏停（`BUSINESS_DISPATCH_AT_OR_AFTER_TOUCH` + 03 `MISSED_STOP_IN_BATCH`）。`metrics.postTouchTaskDeliveries` 对 S5 触碰后不再派发场景为 0。
- **拓扑键精确名**：`TopologySnapshot()` 用 `Dictionary<string, object?>` 输出 `"B"`/`"dialogB"`/`"A"`/`"unrelatedPopup"` 键，避免 JSON camelCase 策略把单字母 `B`/`A` 改写为 `b`/`a`（曾导致 `PROBE_WINDOWS_B_MISSING` 与 03 非目标触碰误判 `MISSED_STOP_IN_BATCH`，已修正并实测）。
- **复用 03 `evaluateRound` 且不改 03**：`receipt-check.mjs` 只读 import `bench/fast-control/interference/judge.mjs` 的 `evaluateRound` 与 `tokenHash`，`ok = failures.length === 0 && judgeVerdict === "pass"`。
  - 探针日志与 03 round schema 的不兼容点在适配层显式映射（与 `receipt-check.mjs` 头部注释一致）：
    1. `probe.interventions` 要求显式带 `via`（限定真实输入类型集合）、`actorKind`（`external-input`/`agent`）、`delivered === true`、有限 `eventAt` 与匹配 `clockDomain`，映射为 03 触碰 receipts；`reportedAsTakeover` 仅对 `stopReason === "user-takeover"` 置 true，避免 `dialog-shown` 被 03 `FALSE_TAKEOVER_STOP` 误报。
    2. `probe.deliveries` 映射为 03 `actions`：只用独立流水自带的 `dispatchAt`/`replyAt`/`treeReadAt`/`text`（`tokenHash` 校验 `TextChanged`）/`foregroundChanged` 构造，**不拿程序自报 `intentAt` 充当已派发证据**；`dispatched === false` 的程序 attempts 仅作未派发补充，未知（`dispatched: null`）不混入。
    3. `transport cancel` 控制帧是单请求取消信号而非窗口级取消回执：适配层用 `dispatchAt >= ev.observedAt` 自查 `DISPATCH_AFTER_CANCEL`（不误伤取消前已入队、取消后才完成的在途动作），交给 03 `interventions` 的只有 `revoke`/`disconnect`（`isGuardedConnection !== false`）且 `evidence` 非空。
    4. 非 peer 任务投递（`d.isPeer !== true`）**不按窗口预过滤**（防止把错窗投递滤掉逃过 `DELIVERY_TARGET_WINDOW_MISMATCH`），每条必须非空 `text`、落在 `report.windowId` 与 `probe.windows.B.hwnd` 且属于 `protectedWindowIds`。`taskDeliveries` 计数必须在 `[businessDispatchedCount, businessDispatchedCount + unknownBusinessResults]` 内；`unknownBusinessResults === 0` 时必须严格等于 `businessDispatchedCount`。
- **其他核验器硬门**：`probe.clock.aligned === true`（严格布尔 true）；`report.windowId` 与 `probe.windows.B.hwnd` 必填且不补默认；每条触碰须可证来源；`expectTakeover` 必须同时有保护窗真实触碰收件与接管归因（缺触碰即使报 `user-takeover` 也拒）；`expectDialogOnly` 须有非 B 的保护内弹窗 `DialogShown` 回执。

## 7. 最短离线复跑指令（PowerShell，t05 工作树根目录）

全部离线：不启动 VM、不碰真实桌面/Raw Input 钩子、不发真实模型请求。**干净检出（无 `native/.build`）可直接运行测试**：`host-integration.test.mjs` 在拉起 Electron worker 前会自动离线 `dotnet build Protocol.Tests.csproj`（`--source C:\offline-nonexistent-feed --ignore-failed-sources -p:NuGetAudit=false`，失败带构建尾部日志 `assert.fail` 不静默跳过），`native-production-disabled.test.mjs` 也会自动离线构建 `CuaWindows.csproj`。本轮已实测删除整个 `native/.build` 后直接跑 `node --test bench/fast-control/guard/*.test.mjs` 自动构建并 **60/60 通过**。

需要环境锚点 `DSH_INSTALL_DIR`（指向 `@deepseek-ai/dsh` 包目录）与 `DSH_NODE_EXECUTABLE`（Electron 可执行文件）；缺任一锚点时真实宿主集成测试显式 `skip`（不会从默认环境猜测拉起 DSH）。`dotnet` 取 `DOTNET_ROOT`（缺省回退 `%LOCALAPPDATA%\Microsoft\dotnet` 或 PATH）。**不要运行 `bench/cases/*.test.mjs`**（旧版真实桌面用例，可能拉起浏览器）。

```powershell
$env:DOTNET_ROOT = Join-Path $env:LOCALAPPDATA "Microsoft/dotnet"
$dotnet = Join-Path $env:DOTNET_ROOT "dotnet.exe"
& $dotnet build upstream/computer-use/cua-windows/native/entry/CuaWindows.csproj --source C:\offline-nonexistent-feed --ignore-failed-sources -p:NuGetAudit=false -p:EnableWindowsTargeting=true --nologo -v:q
& $dotnet build upstream/computer-use/cua-windows/native/tests/Protocol.Tests.csproj --source C:\offline-nonexistent-feed --ignore-failed-sources -p:NuGetAudit=false --nologo -v:q
# 运行原生检查须保持当前 shell 已设 DOTNET_ROOT；当前期望 2712 项
& upstream/computer-use/cua-windows/native/.build/Protocol.Tests/bin/Debug/net10.0-windows10.0.19041/Protocol.Tests.exe
# TS 真实打包检查（生产零守卫 + 检测器自证反例 + 离线 harness 单独打包）
node bench/fast-control/guard/verify-ts-build.mjs
# 守卫全部测试（干净检出自动构建探针；有 DSH 锚点期望 60 项全过）
node --test bench/fast-control/guard/*.test.mjs
# 03 离线回归（未改 03，期望 63 项全过）
node --test bench/fast-control/interference/*.test.mjs
```

`verify-ts-build.mjs` 输出 JSON 字段：`tsBuildOk`（生产 bundle 0 警告 + `node --check` 通过）、`guardBundled: false`、`productionGuardExcluded`（10 个守卫/伪配置/桥标记零命中，含 `GUARD05_RESULT=`、`installFastControlGuard`、`cuaFastGuard`、`fastGuardEnabled`、`BatchGuard`、`armBatchGuard` 等）、`detectorSelfTestOk`（对每个禁用标记逐一注入文本自证检测器非恒真）、`productionBridgeExcluded`、`harnessBuildOk`（测试 harness 入口 esbuild stdin 单独打包通过）、`harnessHasGuardEntry`（确认 harness 产物确实含守卫与桥，证明分离有效）。临时打包目录在 `finally` 删除。

## 8. 测试机制与本轮红 → 绿记录

- **去本地绝对路径**：DSH 包与 Electron 只取自 `DSH_INSTALL_DIR`/`DSH_NODE_EXECUTABLE`（`host-integration.test.mjs` 先校验 `DSH_INSTALL_DIR/package.json` 的 `name === "@deepseek-ai/dsh"`）；`esbuild` 依次尝试 `T05_ESBUILD_BASE`、工作树 `package.json`、由 `git rev-parse --path-format=absolute --git-common-dir` 推导的共享检出 `node_modules`（只读 `createRequire`，严禁联网安装）。worker 临时 bundle 目录结束后删除。
- 必须用 `spawn` + `ELECTRON_RUN_AS_NODE=1` 启动 Electron worker（worker 内自检 `process.type === undefined`）；宿主环境自带 `DSH_INSTALL_DIR`/`DSH_NODE_EXECUTABLE` 锚点时，用 `node --test` 即可继承。
- **C# 线探针 `BatchGuardWireProbe.cs`** 只在 `Protocol.Tests` 测试程序集编译，通过 `--batch-guard-probe` 启动；运行真实 `BatchGuard` 状态机与共享 `BatchGuardTargets`，维护独立投递/触碰/弹窗/控制/到达/veto 账本，支持 `close`/`cancel` 控制帧与 EOF 全连接清理。`SimClient` 连接在 `close` 时被 `clients` 移除并触发 `OnConnectionClosed`；探针本身不开窗口、不装 Raw Input 钩子、不连真实 helper。
- **本轮红 → 绿摘要**：
  1. 纯 JS 测试先行暴露 `callId` 未逐条绑定、`setValue` 全树子串误验、`verifyContains`/`typeText` 未收窄、`clock.aligned` 非严格布尔、缺 `windowId` 补默认、disarm 未确认仍报完成等缺口，先 RED 后修 GREEN（纯单测 `policy`/`receipt-check`/`service` 全绿）。
  2. 原生层新增租约重入/过期清扫/在途 `GUARD_IN_FLIGHT_BUSY`/`dialog-shown`/守卫外目标检查，`Protocol.Tests` 由基线 **2655** 增至 **2686**（task-28）、再增至 **2712** 项全过（task-30）；`DesktopExecutor.BatchGuard.cs` 分别用测试常量与生产无常量离线构建均 0 警告 0 错误，生产二进制不含守卫字符串。
  3. 真实宿主集成首轮抓到 `TopologySnapshot` 的 `B`/`A` 被 camelCase 序列化成 `b`/`a` 导致 `PROBE_WINDOWS_B_MISSING` 及非目标窗误报漏停，改用字典显式键名修复；S7d 外部取消中止 `run_code` 时无最终程序 JSON（`report.steps` 为空），改为以原生 `businessArrivals` 与 `vetoes` 的 `NATIVE_CANCELLED` 记录做强事实断言（未放宽终态或独立账本要求），最终 **21 个宿主场景全过**。

## 9. 证据汇总与未实测边界（不放行 06）

- **已验证（离线 `offline-real-component`）**：
  - `Protocol.Tests.exe` **2712** 项原生可移植检查通过（task-30 新增 26 项在途重入/清扫/原子代际检查）；
  - `node --test bench/fast-control/guard/*.test.mjs` **60/60** 通过（含 **21 个**真实 DSH 宿主 + `ToolsService`/`NodePtcRuntime`/`installCua`/`NativeClient` + C# `BatchGuard` 线探针场景：S0 默认关闭无服务、S1 两步 `setValue`、S2/S3/S3b 触碰拦截（S3 以同单调钟域 `dispatchAt < touch.eventAt <= veto.atMs` 证序）、S4/S4b 非目标与归属弹窗触碰、S5/S5b 条件等待与超时、S6 peer-agent、S7/S7b/S7c 标签隔离/窗口重建与锁屏/撤权、S7d 三种取消子用例、S8 `USER_ACTIVE` busy 耗尽与单次重试、S9 过期快照与陈旧元素、S10 活动提醒保留及并行另一连接 A(101) 独立账本、S11 弹窗三对照、S12 目标解析与守卫外目标 fail-closed、S13 租约停止/过期重入、S14 router close 回收连接+`OnConnectionClosed`+同 key 重连重 arm），且每个场景结束均无租约泄漏；
  - 从**删除 `native/.build` 的干净状态**直接运行上述 `node --test` 自动离线构建探针仍 **58/58** 通过（task-28）；task-30 复跑为 **60/60** 通过；
  - 生产 TS 真实 esbuild 打包（47,581 字节，0 警告，`node --check` 通过）守卫标记 0 命中且检测器自证通过；生产原生 `dsh-cua-windows.exe` 扫描无守卫字符串，正常生产构建与临时 harness 常量构建均通过，剥离 `#if` 源码与 `c93a15f` 一致；
  - 03 离线测试 `node --test bench/fast-control/interference/*.test.mjs` **63/63** 通过（03 文件零修改）。
- **task-30 定向补齐记录**：仅作用于离线已授权的测试接缝（共享 `BatchGuard.cs` + 测试分支 `DesktopExecutor.BatchGuard.cs` 编译/源码结构核验 + `BatchGuardWireProbe.cs` 线探针 + JS `service.mjs` 收尾核对），未改宿主、未开发任何新真实入口；`BatchGuard` 单测覆盖取消/触碰/到期在途拒重入、32 项清扫保护、原子占用与 `Disarm` 互斥、租约丢失/换代/停止拒绝且无租约 peer 连接放行、失败进入零占用残留；线探针改为等待前捕获代际、延迟后单锁进入，真实宿主 21 场景全过。生产与离线 harness 边界保持关闭。
- **未验证 / 保留边界**：
  - 生产原生 `DesktopExecutor.BatchGuard.cs` 内的真实 helper 接线（`RequireControl` 真实窗口控制授权、真实 Win32 前台与窗口实例钩子、Raw Input 钩子到发布版 helper 的端到端）已在生产编译期移除；离线验证覆盖的是共享 `BatchGuard`/`BatchGuardTargets` 与探针 `ObservedWindows`/`pidOf`/token 注入，**不证明真实原生窗口授权/撤权或 Win32 链路端到端成立**。
  - 真实人类硬件介入、真实多 Agent 并发桌面会话、真实模型驱动 `run_code`、独占 Win11 VM 下的 `verify-dsh-cua-plus` 实机验收均未测。`DesktopExecutor.BatchGuard.cs` 的新原子进入/输入汇同步接线经测试常量编译与源码结构断言核验，未在真实 helper 进程内做 Win32 运行时执行；`OnDialogShown` 无任何真实 Win32 来源。`probeRouter` 进程内探针与离线探针 schema 适配只证明离线组件接缝，不外推实机。
  - 遗留审查点清理：原第 1 条（`callId` 未逐条绑定）已改为按 `callId` 建索引核对 `bPre`/`bRes` 及与 `toolAttempts` 的一一映射并排除本地事前拒绝；原第 4 条（`pressKey` 修饰键与复合方法白名单）已彻底移除 `pressKey`/`typeText`/`invoke` 并单独拒绝非空 `modifiers`。
  - 仍留后续审查：第 1 步已执行后 `condition-timeout`/busy 的恢复指引文案是否进一步细分（当前如实给 `needs-confirmation`）；`DesktopExecutor.BatchGuard.cs` harness 接线本身运行时仅在临时常量构建下编译核验、未在真实 helper 进程内跑通。
- **06 放行结论**：**不宣称 05 验收通过，不放行 06**，不修改工单状态或勾选任何 05 验收项。生产 `src/index.ts` 与生产原生构建均完全不含守卫路径。
