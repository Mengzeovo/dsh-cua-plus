# 03 双窗口干扰与真实接管验证装置（v0.3.0 审查修正版）

本目录提供**离线判据、组件核对、T1–T8 场景计划与只读回放**。这里的 `execute` 始终禁用。另一个[封闭实验入口](../lab/README.md)仅有冻结版 T1 无人功能回执，既不是新版保护验收，也不是继续试验的授权。

## 硬性边界

- 不启用系统输入，不设置 `DSH_CUA_ALLOW_INPUT`，不模拟用户输入或鼠标抖动。
- `lab.mjs` 的 `execute` 子命令与 `executeLab` 对任何 CLI 确认标签组合均**恒拒绝**；旧的来宾自动执行器 `guest.mjs`（含按 human 模式全标真人、空 actions 冒充取消完成、伪造断连 setValue、schedule-only 介入兜底）已删除。
- 未来若要恢复实机执行，必须先接入获批的独占实验控制器，逐场景证明系统输入为 false、锁屏/sessionId 状态、唯一 PID+创建时间、精确授权与唯一证据目录，并另行取得授权；不能凭本目录标签自动放行。
- 测试仅用合成样本；`web-target.mjs` 测试只绑定 `127.0.0.1` 临时回环端口。

## 离线命令

```bash
node --test "bench/fast-control/interference/*.test.mjs"
node bench/fast-control/interference/lab.mjs plan
node bench/fast-control/interference/lab.mjs plan --mode human
node bench/fast-control/interference/replay.mjs <guest.json 路径或目录>
```

本目录的 `replay.mjs` 只读重算含 traces 的 `guest.json`。对冻结 T1 证据目录请用 `node bench/fast-control/lab/replay.mjs <目录>`。初始化、读树及两步之间若存在未解释的前台变化，T1 不能因单步回包为 `false` 而通过；前台记录本身不能证明是谁触发了切换。

## 证据契约（判读纪律）

- **统一枚举**：单轮 `verdict` 为 `pass` / `fail` / `insufficient`；聚合 `classification` 为 `stable_repro` / `not_reproduced` / `insufficient` / `not_covered`。未覆盖记录 `notCoveredEntry.verdict` 也是 `not_covered`。
- **实机池准入**：`summarizeScenario` 只收 `provenance.kind === 'real-run'`（评估输出 `provenanceKind === 'real-run'`）且单一 `mode` 的轮次。离线回放/契约轨迹只进 `offlineObservations`；缺来源或混 mode 一律 `insufficient`，不静默剔除后放行。`synthetic-negative` 只证明判据能抓错。
- **时间与入队**：靶子事件创建时间记为 `eventAt`（映射自 `e.wall`），驱动/管道接收时间记为 `observedAt`，二者分开。触碰与派发先后只用 `eventAt` 对比真实入队 `dispatchAt`；只有 `observedAt`、缺 `dispatchAt` 或缺显式 `clock.aligned=true` 时一律 `insufficient`。执行器先读树（`treeReadAt`）再记 `intentAt` 与紧邻方法调用的 `dispatchAt`，绝不硬编码时钟已对齐。
- **介入归因**：不按“距 Agent 动作若干毫秒”猜 actor，只有显式 `actorKind: 'human' | 'external-input'` 才算外部触碰；B/归属弹窗触碰来源未知记 `insufficient`。取消/撤权/断连介入须有非 `schedule-only` 的实际回执 `evidence`，介入报错或缺真实介入均 `insufficient`。human 模式缺对应真人介入也不判 pass 或 not_reproduced。
- **批内让权与弹窗**：触碰后的下一笔业务动作按 `dispatchAt >= touchAt` 判 `MISSED_STOP_IN_BATCH`（`intentAt < touchAt < dispatchAt` 不能豁免）；已在触碰前入队的在途动作与必要释放（cleanup/up）单列。归属弹窗 `DialogShown` 后不得派发业务（`BUSINESS_AFTER_DIALOG`）。
- **误投**：对比目标 `B.hwnd` 与回执 `windowHwnd/hwnd`；动作自身缺 `hwnd` 不会把正确落 B 的收件误判为误投。
- **取消/断连与停因**：未观察到停因时执行器输出 `stopReasonObserved:false`、`reportedAsTakeover:null`，判据拒绝当作无误停。取消必须有非空 `expectedSteps`、真实取消证据与 `cancelled` 终态且无取消后业务派发；空 `actions` 或 `completed` 不算取消完成。断连必须有真实关闭证据和关闭后调用被拒证据（传输探针拒绝或被拒错误码），不得用伪造 `setValue` 冒充。
- **T7 同标签**：同一 `windowId` 的两个标签在任何写之前拒绝并核对 `isolationRefused`，拒绝宣称隔离。

## 场景与拓扑计划（lab.mjs plan）

`buildScenarioPlan({ mode, humanLicense })` 按 `SCENARIOS` 全量枚举 T1–T8 变体，并保证每个模式计划含：
- `cross-app-native`、`same-app-sibling`（同应用两个独立 HWND）、`browser-two-windows`（同浏览器独立窗口）与 `browser-two-tabs`（反例拒绝隔离）拓扑；
- T6 `dialog-only`、`dialog-touch`、`unrelated-popup` 与 T8 `foreground-change`、`foreground-unknown` 等全部变体。

做不到安全验证的项显式标 `plannedCoverage: 'not_covered'` 和原因，主要包括：无模态门禁的弹窗业务批、受控批外的前台变化/前台未知强制构造、模型在途、宿主撤权、真实取消/断连批内接缝，以及无人/双 Agent 下需要真人输入的 T2–T4 触碰与 T5/T6 触碰。受控窗口接缝的 `not_covered` 轨迹进入判据时也只会是 `insufficient`。

## 离线真实组件结论与边界（保留）

由 `native-components.mjs` 内存编译并执行旧版 `WindowActivity.cs`、`OperationPrepare.cs`、`InputGap.cs` 得出的离线结论仍为：窗口活动 notice 在下一模型步前才取、无时间戳且单次 watch 只出一条；受控批内 Step2 在外部触碰后仍会执行 Dispatch；`OperationPrepare` 监听器抛错不否决派发；`InputGap` 对后台 `typeText` 套全局输入静默而原生实现走 PostMessage。这些离线定位证据只进 `offlineObservations`，**不是实机 stable_repro 或误投证据**。

T8 模型在途介入、宿主授权撤销（revoke）、真实取消/断连保护及真人 T2–T6/T8 样本仍须 05/09 在另行授权下完成；当前 03 未获任何实机或人机验收通过结论。
