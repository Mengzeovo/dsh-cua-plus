# 03 双窗口干扰与真实接管验证装置（v0.3.0）

本目录是工单 03（双窗口复现干扰和真实接管）的可复现验证装置。它只使用**预批准的公开测试接缝**：受控窗口公开 API（`cua_run_code` 内的窗口读树/写动作、MCP 取消与连接断开）加**靶子独立收件回执**（受控 WinForms 靶子 stdout 事件哈希与独立 Web 靶子 DOM 事件回执），不扩大接缝、不改动任何保护逻辑。

## 硬性边界

- **绝不启用系统输入**：不设置 `DSH_CUA_ALLOW_INPUT`，不调用任何模拟用户输入/鼠标抖动脚本（`startJiggle` 等）。`lab.test.mjs` 对 `lab.mjs` 与 `guest.mjs` 源码做静态守卫。
- **实机（Win11 来宾 `DSH-CUA-WIN11`）只在另行明确授权后运行**：本工单交付时**未执行任何实机 VM 轮次**。默认 `lab.mjs`（无参数或 `plan`）只打印 JSON 计划，`willTouchVm:false`、`willTouchDesktop:false`、`willUseNetwork:false`。
- `web-target.mjs` 只绑定宿主机/来宾本机 `127.0.0.1` 的随机临时回环端口，不访问外网；浏览器靶子使用独立临时 `--user-data-dir`，结束时按该配置目录精确清理。
- 全程用中文输出与报告；测试使用 Node 内置 `node:test`，无需第三方包。

## 入口命令

### 1. 离线测试（宿主机直接可跑，无桌面/VM/外网副作用）

```bash
node --test bench/fast-control/interference/*.test.mjs
```

### 2. 离线回放核对（只读，绝不写文件）

```bash
node bench/fast-control/interference/replay.mjs <guest.json 路径 或 含 guest.json 的目录>
```

- 读取 `guest.json` 的 `traces`（原始受控轮次轨迹），用同一个 `judge.mjs evaluateRound` 重算，用 `assembleReport` 重新汇总并与文件内 `summary.groups` 的 `classification`、`counts` 及 `evaluations` 的 `verdict` 逐项核对。
- 一致退出 `0` 并输出重算分组；不一致、缺 `traces` 或缺 `summary.groups` 时退出非零并用中文打印原因，**绝不修改证据文件**。

### 3. 实机计划预览（只输出计划，不触碰 VM）

```bash
node bench/fast-control/interference/lab.mjs plan
node bench/fast-control/interference/lab.mjs plan --mode dual-agent
node bench/fast-control/interference/lab.mjs plan --mode human
```

### 4. 后续受权实机执行入口（本次未执行，需负责人另行授权后手工运行）

通用授权门（缺一不可）：`--ack-exclusive-lab`（确认独占 `DSH-CUA-WIN11` 来宾）、位于检出目录之外的绝对路径 `--evidence-dir`、固定未修改基线 `--baseline v022`（`e417c971cffff76ce776121b6bb4977cb0375591`）或 `--baseline integration-base`（`c93a15f08c362cfd62e3a61d6ede3fa20c3a60f8`），且环境中不得存在 `DSH_CUA_ALLOW_INPUT`。

- 无人值守：
  `node bench/fast-control/interference/lab.mjs execute --mode unattended --ack-exclusive-lab --evidence-dir <外部目录>`
- 双 Agent 介入（两个独立 cua-mcp 客户端共享后端，不模拟用户输入）：
  `node bench/fast-control/interference/lab.mjs execute --mode dual-agent --ack-exclusive-lab --evidence-dir <外部目录>`
- 人机受控（额外强制三件套）：
  `node bench/fast-control/interference/lab.mjs execute --mode human --ack-exclusive-lab --ack-human-protocol <方案编号> --human-participant <参与者代号> --ack-no-simulated-input --evidence-dir <外部目录>`
- 原生投递探针插桩轮（显式标记，不得冒充未修改原版；只改临时导出 `Input.cs` 的 3 处 `Win32.PostMessage(` 为 `Boundary03.Post(`，只记录一次原 `PostMessage` 调用，不调 `Take`、不清空通知）：
  在以上命令加 `--build-kind baseline-probe-trace --ack-probe-trace`。

实机执行时 `lab.mjs` 会：核对 VM 运行与 Doctor、在检出外临时目录构建固定 commit 的隔离基线副本、打白名单 `bundle.tar` 并核对 SHA256、经 `vm.ps1 -Interactive` 推入来宾全新目录与全新空白 `DSH_HOME`（离线 pnpm/npm 环境）、核对 Plus 载荷与辅助程序路径哈希、运行 `guest.mjs`、把结果写成外部证据目录的 `guest.json` / `report.json` / PNG 截图，并在 `finally` 里验证来宾临时目录与进程全部清理、`C:\DeepseekHarness` 原安装哈希前后不变。

## 判据、四分类与 `not_covered`

- 单轮结论：`pass` / `fail`（`evidence-insufficient` 为取证不足，不算安全通过也不算复现失败），每条 finding 带机器可读 `code`（如 `MISDELIVERY`、`MISSED_STOP_IN_BATCH`、`FALSE_TAKEOVER_STOP`、`BUSY_MISLABELED_AS_TAKEOVER`、`B_BLOCKED_BY_GLOBAL_BUSY`、`ACTIVE_FOREGROUND_STEAL`、`SAME_WINDOW_TAB_ISOLATION`、`DISPATCH_AFTER_REVOKE`、`DISPATCH_AFTER_CANCEL`、`STALE_OBSERVATION_DISPATCH` 等）。
- 聚合四分类（`summarizeScenario` / `assembleReport`）：
  - `stable_repro`（稳定复现）：同一原因码签名（非 evidence 级 finding 的 code 集合）在样本池中出现次数达到 `minSamples`。只有稳定复现才给出候选修复点 `candidateFixPoints`。
  - `not_reproduced`（未复现）：**必须是受权实跑且未触发**、有效样本数达标才进入此分类；带 `preventiveRegressionOnly: true` 与“预防性回归、不能据此宣称已定位鼠标串扰”说明。
  - `insufficient`（取证不足/采样不足）：有效样本不足或 `evidence-insufficient`。
  - `unattributable`（无法归因）：证据字段缺失或来源不明，不能归因于用户/对端 Agent/程序自身。
- `not_covered`（未覆盖）：单独记录未执行项与具体原因，**不计为通过、不计为未复现、不计为失败**。

### 必须牢记的解释纪律

1. **未执行实机 ≠ 实机未复现。** 本次交付的离线证据不能改写为实机分类。`summarizeScenario` 对 `provenance.kind !== "real-run"` 的轮次只放进 `offlineObservations`（供定位），实机分类池为空时返回 `not_covered`。
2. **提示次数 ≠ 误接管次数。** `WindowActivity` notice 只是提醒；接管/误投/未让权必须另有窗口归属、前台轨迹与目标窗口独立收件交叉佐证。
3. **误投必须靠独立收件证据。** `MISDELIVERY` 仅当**非目标窗口**（`windowHwnd !== B.hwnd` 且 `hwnd !== B.hwnd`）收到与 Agent token 哈希一致的 `TextChanged` 时成立，不靠前台截图猜测。
4. **`foregroundChanged: null` 或字段缺失不等于未变化。** `FOREGROUND_UNKNOWN` / `FOREGROUND_SOURCE_UNKNOWN` 单独标记取证不足；被拒绝派发（`dispatched:false` 或有 `errorCode`）不做前台偷切误判。
5. `cua-mcp` 接缝没有模型 `pre-step`：`guest.mjs` 如实记录 `notices.observed = "not-observed-in-mcp"`，这**不等于**运行期没有产生提醒。

## 离线真实组件已证事实（非实机结论）

以下事实由离线测试直接内存编译并执行 checkout 中真实的 `WindowActivity.cs`、`OperationPrepare.cs`、`InputGap.cs`（`native-components.mjs` / `NativeHarness.cs`）与源码核对得出，并已用 `git show e417c97...:<rel>` 验证相关文件与 v0.2.2 完全一致：

1. **`WindowActivity` 按顶层 `(HWND, pid)` 精确匹配**：A 窗口的外部输入不会通知 watch 在 B 上的 `AppHandle`；自身 `actor` 的 `Dispatch` 不通知自己；另一 Agent（peer）触发 `source = "agent"`；未打 `AgentInputTag(0x44534843)` 的 `WM_INPUT` 触发 `source = "external-input"`；超过 `recentActivityWindowMs`（默认 30000ms）不通知。
2. **单次 watch 最多产生 1 条 notice 且会被消耗**：B 连续 3 次外部触碰只出 1 条 `Pending` notice，首次 `Take` 后队列排空、后续触碰不再出新 notice。`Notice` 只有 `AppHandle / WindowId / Source`，**无时间戳**；`Take` 清空 `Pending` 不动 `Watches`；不同 reader 键（`readKey`）各自排空自己的 `Pending`。
3. **批内 Step2 不会因外部触碰 B 而被拦（离线真实组件批回放）**：外部在 clock=1200 触碰 B，原生队列产生 notice，但同一受控批的 Step2 在 clock=1300 仍执行 `Dispatch`（未被拦），直到批后 `Take` 才取到那 1 条无时间戳通知。转成 `offline-real-component` trace 交给 `judge` 判 `MISSED_STOP_IN_BATCH`（fail），仅作定位，不进实机 `stable_repro`。
4. **`InputGap` 政策表与真实实现不一致**：`InputGap` 对 `typeText` 恒返回 `useSystemInput: {500,1000,"all"}`（套全局 all 输入静默），而 `Input.cs` 的 `ResolveType` 实际走 `PostMessage(recipient, WM_CHAR)` 后台发字，并不调 `SendInput`；`setValue` 和 `direction:"up"` 的释放动作返回 `null`（不受全局输入静默限制，这保证必要释放不被误拦）。
5. **`scroll` 不是后台动作**：`ResolveScroll` 走 `SendInput` 移动系统指针并调用 `Hit` 要求前台/无遮挡。因此双 Agent 自动计划里**不把 `scroll` 当作后台并行样本**（`T4 a-scroll` 在双 Agent 下标 `not_covered`）。
6. **`OperationPrepare` 不能兜底批内让权**：只有窗口内指针请求发 `wait:true` 且最多等上限 2s，**超时后仍正常执行 `perform`**；`wait:false` 立即执行；`cua/operation-prepare` 监听器抛错只被 `logger.warn` 吞掉，`prepare` 后无条件发 `dispatch`。只有外部取消或 `verify`（几何矩形与 DPI `RequireUnchanged`）失败才拦截。读取者 `readKey` 会排空同 owner 队列，不能靠不同读取者隔离共享状态。
7. **`recent-activity.ts` 只在宿主 `agent/pre-step` 取 `takeWindowActivity` 并追加 `<system-reminder>`（`cua-activity`）**：`cua-mcp` 没有模型 pre-step，因此受控窗口公开接口接缝无法证明“模型收到了提醒”。

## 实机未执行 / 取证不足 / 未覆盖清单

- **本次全部实机模式（unattended / dual-agent / human-controlled）均未执行**：本环境边界禁止触碰 VM、桌面、真实模型与系统输入，故无实机 `stable_repro`、无实机 `not_reproduced`。这是交付边界，不是“已验证无故障”。
- **接缝内原理上不可证的项**（`T8 model-in-flight`、`T8 revoke` 标 `coveredAtControlledWindowSeam:false`，计划中列 `not_covered`）：
  - 模型请求在途（in-flight）时的外部介入与模型实际收到 `<system-reminder>`：需要真实模型调用与费用授权，且必须到 `05`（批内让权）/`09`（宿主 pre-step 与授权撤销）层验证。
  - 宿主应用授权撤销（`revoke`）：属于宿主权限存储/授权状态接缝，不在 `cua-mcp` 受控窗口接缝内。
  - `T8 input-busy`（`USER_ACTIVE`）：只由非 Agent 的真实物理输入触发，Agent 自己的输入带 `AgentInputTag` 不算 `USER_ACTIVE`；无人/双 Agent 模式禁止模拟系统输入，只可在获准 `human-controlled` 下由真人制造。
  - `T2–T4`（A 活动 B 执行/不执行）的正式物理样本配额与 D0/D1 端到端速度测量：不在本次交付范围内；无人值守计划把 `T2–T4` 与需要人类触碰 B 的 `T5`/`T6` 变体显式列为 `not_covered`，不拿 A 无真实收件或程序触碰冒充人类触碰。

## 交接给 `05`、`09` 的接缝

- **`05`（批内让权）**：可直接复用 `T5` 的 `between-actions`、`between-click`、`while-waiting-control` 受控窗口接缝与 `MISSED_STOP_IN_BATCH` 判据（已内置 `cleanupOnly`/`up` 释放豁免与 `dispatchAt < touch` 的在途动作豁免）。修复目标：在每次业务派发前核对目标/归属弹窗外部活动并让权，同时不误伤必要释放与已在前台在途的动作。
- **`09`（宿主与模型层）**：仍需独立验证模型是否收到 `<system-reminder>`、快速模型请求在途介入、宿主授权撤销（`revoke`）、T2–T4 正式样本配额与 D0/D1 端到端速度。

## 文件索引

- `judge.mjs` / `judge.test.mjs`：纯判据与聚合分类（23 项测试）。
- `native-components.mjs` / `NativeHarness.cs` / `native-components.test.mjs`：内存编译并执行真实 `WindowActivity.cs` / `OperationPrepare.cs` / `InputGap.cs`，`Input.cs` 源码交叉核对与 v0.2.2 哈希比对。
- `Fixture03.cs` / `fixture-compile.test.mjs`：C#5 WinForms 双角色靶子（A/B、归属模态弹窗 `dialogB`、同进程无关非模态弹窗 `unrelatedPopup`、20ms 前台轨迹与输入过滤器回执、SHA256 前 16 位值哈希）。
- `matrix.mjs` / `matrix.test.mjs`：四种拓扑与 T1–T8 场景目录登记。
- `scene.mjs` / `scene.test.mjs`：可序列化公开窗口批执行器与 `runControlledRound` 轨迹组装（T7 同窗口标签在任何写之前拒绝执行并标记 `isolationRefused`）。
- `web-target.mjs` / `web-target.test.mjs`：仅 `127.0.0.1` 的浏览器/标签靶子与 DOM 事件回执。
- `guest-helpers.mjs` / `guest-helpers.test.mjs`：cua 批代码生成、回执映射、计划与汇总。
- `probe-trace.mjs` / `Boundary03.cs` / `probe-trace.test.mjs`：仅临时导出目录的 `PostMessage` 只读 tap 探针（不消费通知）。
- `lab.mjs` / `lab.test.mjs`：宿主计划预览与后续受权执行入口（默认不触碰 VM/桌面/网络）。
- `guest.mjs`：仅在来宾内运行的受控执行器（校验哈希/桌面空闲、编译启动靶子、核对选中窗口 HWND 与靶子 `Shown` HWND 一致、跑批、汇总回执与 base64 分块回传）。
- `replay.mjs` / `replay.test.mjs`：纯离线只读回放核对 CLI。

## 本次真实红 → 绿记录（摘要）

- `judge.mjs` 对“取消前已排队（`intentAt < cancel`）、取消后才派发（`dispatchAt >= cancel`）”原本漏判：新增测试先红（退出码 1），把条件改为 `(a.intentAt >= iv.observedAt || a.dispatchAt >= iv.observedAt)` 后转绿（`judge.test.mjs` 23/23 通过）。
- 取消发出后 B 仍收到新 `TextChanged` 独立收件（以靶子事件创建墙钟 `eventWall` 对比 `iv.wallAt + 5ms`，避免管道读取延迟误判）：先加测试红（退出码 1），补 `eventWall` 规则后转绿。
- `replay.mjs` 回放核对：先写 `replay.test.mjs` 因模块不存在报 `ERR_MODULE_NOT_FOUND`（退出码 1），实现后 2/2 绿。
- 全套离线测试合并运行：`node --test bench/fast-control/interference/*.test.mjs` 共 **54 项全部通过**（包含真实 C# 组件内存编译运行、`Fixture03.cs` C#5 编译、探针编译验证）。
