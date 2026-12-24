# 05 批内接管保护（fast-control/guard）

本目录实现受权批内最短两步路径与四层让权保护。**普通构建不含守卫或启用开关。** 只有离线测试和专用隔离候选会构造守卫，任务还须显式选择 `optIn: { enabled: true, source: "explicit-task-optin" }`。这不是 05 实机验收通过的证据，**不放行 06**。

## 1. 生产零守卫与离线入口边界

- **普通 TS 入口不启用守卫**：`upstream/computer-use/cua-windows/src/index.ts` 安装原有 CUA 提供方和受限制的可选判断服务，不安装批次守卫或启用快速执行。判断服务本身不派发桌面动作。
- **`cuaFastGuard` 服务从不 `ctx.provide`**：`fast-control/guard/service.mjs` 的 `installFastControlGuard` 只**返回** `service` 对象供调用方持有，不向 Cordis `Context` 挂载 `cuaFastGuard` 服务（`enabled: true` 和 `enabled: false` 都不挂载）。
- **显式禁用零副作用**：`installFastControlGuard(ctx, { enabled: false, ... })` 不查询 `tools`、不注册任何钩子、不调用 `nativeBridge`，`runTwoStep` 直接返回 `{ outcome: "not-executed", stopReason: "FAST_GUARD_DISABLED", businessDispatchedCount: 0 }`。`enabled: true` 必须显式传入 `options.nativeBridge`（守卫不再通过 `ctx.get("cuaBatchGuard")` 兜底找桥）。
- **离线组件入口**：`installFastControlGuard(ctx, { enabled: true, nativeBridge, provenanceKind: "offline-real-component", transportLabel? }).runTwoStep({ taskId, optIn, appHandle, windowId, steps: [step1, step2], waitBeforeSecond?, deadlineMs?, busyRetry?, agent, signal? })`。
  - 由宿主在构造守卫时固定入口：通用测试用 `run_code`，`dedicatedCua: true` 使用 `cua_run_code`。预检和两步程序都经原 Agent 的 `tools.execute` 与原授权通道；不可由任务指定工具，失败不换入口。程序用局部作用域，避免覆盖专用环境内的同名变量。
  - 专用离线对照使用 rc.4 的原生工具注册器、持久 CUA 程序和 C# 线探针：只观察 A、B，正常时两次写 B 同一字段，另验步间接管及第二次请求到达后写前拦下。它不含虚拟机控制器、真实窗口收件或人工接管。
- **封闭候选 `v030-guard05`**：由既有控制器锁定完整提交，单次会话只允许两台受控窗口进程。通过原 Agent 完成只读观察再执行两次 B 填写，不点击确认。单次请求、每步独立收件前缀、当前快照、前台 A、守卫事件及清理均须核对。未获单次许可不启用虚拟机；采样不等于连续观测。
- **原生守卫桥（仅隔离测试显式构造）**：`upstream/computer-use/cua-windows/src/batch-guard-bridge.ts` 的 `installBatchGuardBridge`（保留导出供离线 harness 使用，生产 `index.ts` 不引用）。懒创建独立控制连接（`recentActivityWindowMs: "off"`，串行队列，绝不调用 `takeWindowActivity`）。
- **私有控制请求**：`armBatchGuard { appHandle, windowId, snapshotId, durationMs }`（1000–120000ms）、`getBatchGuardStatus { guardId }`、`disarmBatchGuard { guardId }`、`cancelBatchGuard { guardId, reason, category }`。全部经 `WireJson` 与 `NativeRequest.Parse`；禁止额外字段、`prepare` 和缺失绑定。
- **生产原生构建级硬关闭**：
  - `Protocol.Tests.csproj` 自身定义 `CUA_BATCH_GUARD_HARNESS`，不自动传递给引用的协议项目。隔离候选和 `Guard05` 配置的正式测试显式把编译常量传给两个项目；生产构建脚本和项目均不设置。
  - `BatchGuardAdmission` 只在隔离构建中向嵌入协议的 `oneOf` 补充四个严格的控制请求，未改生成文件。普通协议直接在 `NativeRequest.Parse` 以 `INVALID_ARGUMENT` 拒绝这些请求，执行器也不包含守卫代码。
  - 剥离 `#if` 常量块后的 `DesktopExecutor.cs`/`DesktopActivity.cs`/`WindowInputMonitor.cs` 与 v0.2.2 基线 `c93a15f` **逐字符一致**（测试强制断言）。
  - `batch-guard-bridge.ts` 的 TS 类型声明合并中 `Context.cuaBatchGuard` 可选声明仅在该离线文件内，生产打包图不含该文件。

## 2. 窄白名单、单节点验证与参数约束

- **业务方法白名单仅 `setValue`**（`BUSINESS_ALLOWED_METHODS = ["setValue"]`）。收窄原因：`typeText`/`pressKey` 落点依赖当前焦点、不可单凭树精确核验；`invoke` 没有可回读单值证明语义副作用；修饰键组合增加非预期快捷键风险。因此 `typeText`/`pressKey`/`invoke`/`paste`/`click` 等在 `validateTaskInput` 一律以 `METHOD_NOT_ALLOWED` 事前拒绝。
- **复合修饰键与非空修饰键拒绝**：任何非空 `modifiers` 以 `MODIFIERS_FORBIDDEN` 拒绝。
- **目标节点与 `value` 约束**：`elementId` 须匹配 `/^[A-Za-z0-9/_-]{1,128}$/`；`value` 须为 1–512 字字符串，且不含英文双引号字符、控制字符或换行（否则 `VERIFICATION_UNPROVABLE`）。
- **单节点精确回读**：仅接受原生 `AccessibilityText.Format` 的唯一节点行（例如 `- [42/123] Edit valueWritable=true "文本 1" = "值"`）。填写要求可写、未禁用的 Edit。截断、不可读、缺失、多义、窗口或应用不符均停。
  - 派发前目标节点值已等于期望 `value` → `VERIFICATION_PREEXISTING`（`preDispatchRefused: true`，业务零派发，`not-executed`）。
  - 后置验证要求 `postNode.value === step.params.value && postNode.value !== preNode.value`。
- 相邻两步间没有等待时，第一步的完整回读兼作第二步定位。等待、重试后重新读取；每次写前都复核授权和守卫，写后都独立回读。
- **目标解析零默认窗口（共享 `BatchGuardTargets`）**：`OptionalWindowId`/`RequireWindowId` 与 `SelectUniqueAuthorized` 同时被真实测试分支 `DesktopExecutor.BatchGuard.cs` 和线探针 `BatchGuardWireProbe.cs` 调用，避免双实现漂移：
  - 缺 `windowId`、空串、非正整数串、`0` → `INVALID_ARGUMENT`；未观察或非当前 app 的窗口 → `WINDOW_CHANGED`；绝不把缺失/坏 `windowId` 默填为 B 窗（线级 S12 6 组负例实测 `businessArrivals` 与 `deliveries` 均保持 0）。
  - `armBatchGuard` 要求目标 `appHandle`+`windowId` 恰被一个存活且已观察该窗口的连接匹配，否则 `GUARD_TARGET_UNAUTHORIZED`（0 个）或 `GUARD_TARGET_AMBIGUOUS`（>1 个）。
  - 业务调用前必须已在本连接观察目标窗口（或对本窗口 `getState` 观察），且 `setValue` 的 `elementId` 必须是该窗已知节点。

## 3. 四层保护位置（离线 harness 逻辑）

1. **隔离构建的窗口保护**：注册时校验本次完整观察、连接与窗口实例。复用 `RecipientWatch` 监听目标进程的弹窗、销毁、父级变化及桌面前台切换。归属弹窗只能触发停止，不能成为写入目标。Raw Input 落点不明按未知停发，不算人工接管。
2. **宿主工具守卫（`service.mjs`，仅显式 enabled 时注册）**：窄过滤 `tools.guard`、`tools/pre-execute`、`tools/result`，只作用于本任务 `outerCallId`、`exec.agent === t.agent` 且 `exec.name === "cua"` 的调用：
   - 每次业务 `pre-execute` 查 `bridge.status` 后严核：`!st.stopped && st.active === true && st.guardId === t.guardId && st.appHandle === t.appHandle && String(st.windowId) === t.windowId`，任一不符原生前拒绝。
   - `await bridge.status` 返回后**重查** `localStop`、外部 `signal.aborted` 和本地 `deadlineAt`（本地超时保留 `TASK_DEADLINE_EXCEEDED` 与 `deadline` 类别），堵住 await 窗口期取消/过期竞态。
3. **原生 Perform 紧前单锁核验+占用与输入汇同步（`GuardPerformAsync` -> `BatchGuard.EnterProtectedPerform`）**：分离的 `BeforePerform` 与 `EnterPerform` 之间存在可抢占间隙，现已移除旧 `EnterPerform(connection, window)`/`ExitPerform(connection, window)` API，测试分支（`DesktopExecutor.BatchGuard.cs`）与线探针（`BatchGuardWireProbe.cs`）统一改用共享的 `CaptureRequestGuard` + 单锁 `EnterProtectedPerform` + 句柄 `ExitPerform(handle)`：
   - 在桌面排队前把租约代际写入请求上下文，等待后不得改绑；在 UIA 线程对 `setValue` 再检查一次原租约、窗口、前台与取消。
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

## 5. 租约生命周期与弹窗对照（离线）

- **停止/取消/到期后在途租约保护优先于重入与清扫**：只有 `Stopped=true && InFlightCount == 0` 的旧租约才可被同窗口重入清理或全局 32 条已停历史上限清扫。若旧租约虽已 `Stopped`（无论因外部触碰、Cancel 还是到期 `monitor-expired`），但 `InFlightCount > 0`，`Arm` 同窗口仍抛 `GUARD_TARGET_ALREADY_GUARDED`、`Disarm` 仍抛 `GUARD_IN_FLIGHT_BUSY`、32 项清扫也绝不删它；直到句柄 `ExitPerform` 退出后才可重新 `Arm`（`BatchGuardChecks` 7d 含取消/触碰/到期三条路径与 37 条历史租约触发清扫的定向回归）。停止且无在途后的 `HasActiveLeases` 为 false。
- **懒清扫过期**：`ExpireDueLeasesLocked(now)` 在 `HasActiveLeases`/`Status`/`Arm`/`EnterProtectedPerform` 等入口调用，租约超过 `DeadlineMs` 懒清扫为 `monitor-expired`/`monitor-expired`（类别），过期后可立即重新 `arm`（S13 实测 1000ms 租约到期 → `monitor-expired` → 再次 arm 成功）。
- **在途 `disarm` 保护**：`InFlightCount > 0`（`Perform` 正在执行）时 `Disarm` 抛 `GUARD_IN_FLIGHT_BUSY`，防止提前撤保护；无在途时 `Disarm` 直接移除租约。
- **断连联动**：`OnConnectionClosed(connection)` 将该连接名下未停止租约全部 `Trip("connection-closed", "disconnected", "system")`。
- **离线弹窗三对照（S11 + S4b；全部通过探针注入的 `DialogShown` 事件，无真实 Win32 弹窗来源）**：
  - 归属弹窗 203 **仅出现**（非激活 `probe:showDialog`，不改 `fgRoot`、不产生触碰）：任务 `stopReason === "dialog-shown"`、`stopCategory === "dialog-shown"`、`outcome === "yielded"`、第 2 步 0 投递、前台根窗口不变、`receipt-check` 以 `expectDialogOnly: true` 且 03 判 `pass`（`BUSINESS_AFTER_DIALOG` 阻止弹窗后业务）。
  - 无关窗 301（同 PID 但根属主 301）**弹窗出现**：任务照常 `verified-completed`（301 不触发 `BUSINESS_AFTER_DIALOG`），独立证据核验通过。
  - 归属弹窗 203 **被触碰**：锁存 `user-takeover` 让权（S4b），`receipt-check` 以 `expectTakeover: true` 核验通过。

## 6. 独立证据账本、真实时钟域与 03 `evaluateRound` 复用

- **探针真实单调时钟（已删除 `NextStamp()` 的 `+1` 编时间）**：所有探针事件时间戳统一用 `StampNow() = Stopwatch.GetTimestamp() * (1000.0 / Stopwatch.Frequency)`（双精度小数毫秒，同一 `stopwatch-monotonic-ms` 时钟域，`probe.clock = { domain: "stopwatch-monotonic-ms", source: "Stopwatch.GetTimestamp", aligned: true }`）。业务流水、触碰、弹窗、控制事件、veto 都带同一 `clockDomain`，跨钟域或缺时钟域一律判失败。
- **探针的到达、写前检查和投递分开核对**：`businessArrivals.dispatchAt` 只代表请求到达离线探针处理器，`deliveries.performedAt` 代表模拟写入。接管或仅弹窗用例须提供同一时钟域的到达记录；干预后才到达的本任务请求即使随后被拒也不算“未发出”。旧请求完成跨过干预时刻则单列在途。
- **隔离守卫事件**：`request-bound` 表示绑定原租约、尚未等待队列；`write-check` 是写前最后一次守卫复核通过，仍可能取消；`self-dispatch` 在操作报告派发后记录。通过顺序号区分“第二步未到达”和“已到达、写前被拒”。这三者均不替代实际原生入队时刻或真实控件收件。
- **复用 03 的统一判据**：`receipt-check.mjs` 导入 `evaluateRound` 与 `tokenHash`，只有独立对账无误且 03 通过时，`ok` 才为真。仅弹窗用例要求目标 B、弹窗实例、归属窗口、保护范围与实际出现事件一致。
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
# 运行原生离线检查，当前 shell 需设 DOTNET_ROOT
& upstream/computer-use/cua-windows/native/.build/Protocol.Tests/bin/Debug/net10.0-windows10.0.19041/Protocol.Tests.exe
# 使用同一正式项目和静态项目引用，在独立配置下验证候选协议，不启动桌面助手
& $dotnet build upstream/computer-use/cua-windows/native/tests/Protocol.Tests.csproj -c Guard05 -p:DefineConstants=CUA_BATCH_GUARD_HARNESS --source C:\offline-nonexistent-feed --ignore-failed-sources -p:RestoreLockedMode=true -p:NuGetAudit=false --nologo -v:q
& $dotnet upstream/computer-use/cua-windows/native/.build/Protocol.Tests/bin/Guard05/net10.0-windows10.0.19041/Protocol.Tests.dll --guard05-admission
# TS 真实打包检查（生产零守卫 + 检测器自证反例 + 离线 harness 单独打包）
node bench/fast-control/guard/verify-ts-build.mjs
# 守卫全部测试（自动构建 Guard05 探针，控制请求也经正式协议校验）
node --test bench/fast-control/guard/*.test.mjs
# 03 离线回归（未改 03，期望 63 项全过）
node --test bench/fast-control/interference/*.test.mjs
```

`verify-ts-build.mjs` 输出 JSON 字段：`tsBuildOk`（生产 bundle 0 警告 + `node --check` 通过）、`guardBundled: false`、`productionGuardExcluded`（10 个守卫/伪配置/桥标记零命中，含 `GUARD05_RESULT=`、`installFastControlGuard`、`cuaFastGuard`、`fastGuardEnabled`、`BatchGuard`、`armBatchGuard` 等）、`detectorSelfTestOk`（对每个禁用标记逐一注入文本自证检测器非恒真）、`productionBridgeExcluded`、`harnessBuildOk`（测试 harness 入口 esbuild stdin 单独打包通过）、`harnessHasGuardEntry`（确认 harness 产物确实含守卫与桥，证明分离有效）。临时打包目录在 `finally` 删除。

## 8. 测试机制与边界

- **去本地绝对路径**：DSH 包与 Electron 只取自 `DSH_INSTALL_DIR`/`DSH_NODE_EXECUTABLE`（`host-integration.test.mjs` 先校验 `DSH_INSTALL_DIR/package.json` 的 `name === "@deepseek-ai/dsh"`）；`esbuild` 依次尝试 `T05_ESBUILD_BASE`、工作树 `package.json`、由 `git rev-parse --path-format=absolute --git-common-dir` 推导的共享检出 `node_modules`（只读 `createRequire`，严禁联网安装）。worker 临时 bundle 目录结束后删除。
- 必须用 `spawn` + `ELECTRON_RUN_AS_NODE=1` 启动 Electron worker（worker 内自检 `process.type === undefined`）；宿主环境自带 `DSH_INSTALL_DIR`/`DSH_NODE_EXECUTABLE` 锚点时，用 `node --test` 即可继承。
- **C# 线探针 `BatchGuardWireProbe.cs`** 只在 `Protocol.Tests` 测试程序集编译，通过 `--batch-guard-probe` 启动；运行真实 `BatchGuard` 状态机与共享 `BatchGuardTargets`，维护独立投递/触碰/弹窗/控制/到达/veto 账本，支持 `close`/`cancel` 控制帧与 EOF 全连接清理。`SimClient` 连接在 `close` 时被 `clients` 移除并触发 `OnConnectionClosed`；探针本身不开窗口、不装 Raw Input 钩子、不连真实 helper。
- 隔离宿主使用探针，不驱动 Win32。真实 helper 已有事件接线，但未实测弹窗时序、跨进程归属、撤权或接管。普通构建不包含此入口，不能据离线结果开启快速批次或放行 06。
