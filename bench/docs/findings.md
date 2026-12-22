# 原版基线与发现

被测：DeepSeek Harness 0.3.0-rc.2（本机安装，未改动）。层级：对象接口层（`dsh --profile cua-mcp`，不调模型）。
环境：Windows 11 专业版 26300，AMD Ryzen 9 9950X，主屏 2560×1440；网页靶子用 Edge 应用窗口（默认开 `--force-renderer-accessibility`），原生靶子是 csc 编译的 WinForms/WPF 程序。
数字取自 `results/baseline/`：2026-12-17 上午、桌面解锁时的单次运行。后续多跑几次取中位数。

## 用例 1：网页表单填 50 个字段

| 方法 | 总耗时 | 找控件（读 1 次树） | 每个字段 p50 / p95 |
| --- | --- | --- | --- |
| `setValue` | 1.75 秒 | 0.46 秒 | 25.1 / 30.4 毫秒 |
| 滚进可见区 + `click` + `typeText` | 3.34 秒 | 0.45 秒 | 55.9 / 66.7 毫秒（滚动 24.8、点击 5.7、打字 24.7） |

- `setValue` 让网页收到 input、change 事件各一次；`typeText` 每个字符触发一次 input。
- 限制：直接点击还在窗口外的控件会报 `INVALID_ARGUMENT`（坐标必须在窗口内），要先 `ScrollItem.ScrollIntoView`。
- 限制：`typeText` 要求桌面安静 0.5 秒。你正在用电脑时报 `USER_ACTIVE`、不执行，只能等待重试；用例记录重试次数。

## 用例 2：长列表里按下倒数第 10 行

| 行数 | 读树（默认上限） | 读树（上限 10000） | 按下 | 总耗时 |
| --- | --- | --- | --- | --- |
| 100 | 0.44 秒，225 行，找到 | 不需要 | 36 毫秒 | 0.48 秒 |
| 1000 | 1.21 秒，截断在 2001 行，没找到 | 1.48 秒，2025 行 | 33 毫秒 | 2.73 秒 |
| 3000 | 1.31 秒，截断，没找到 | 3.04 秒，6025 行 | 33 毫秒 | 4.39 秒 |

- 默认最多读 2000 个元素，大页面直接截断；Windows 允许的最大值是 10000，再大的请求被辅助程序拒绝（不符合操作格式）。
- 读树约 0.35–0.4 秒固定开销，再加每 1000 个元素约 0.4 秒：(3.04 − 1.48) 秒 ÷ (6025 − 2025) 行 ≈ 0.39 毫秒/行。按下本身只要三十几毫秒，时间几乎都花在读树上。

## 用例 3：等待动态出现的按钮

页面在“开始”被按下后延迟 D 毫秒插入“确认”按钮，程序反复读树，看到就按下；反应延迟 = 页面记录的“按钮出现 → 收到点击”，每种 5 轮。

| 延迟 D | 读法 | 反应延迟 p50 / p95 | 每次读树 p50 | 按下 |
| --- | --- | --- | --- | --- |
| 500 毫秒 | 整树 | 208 / 284 毫秒 | 346 毫秒 | 22–28 毫秒 |
| 500 毫秒 | showDiff | 232 / 247 毫秒 | 346 毫秒 | 22–29 毫秒 |
| 3000 毫秒 | 整树 | 153 / 364 毫秒 | 351 毫秒 | 23–42 毫秒 |
| 3000 毫秒 | showDiff | 144 / 246 毫秒 | 348 毫秒 | 22–44 毫秒 |

- 反应延迟受读树间隔限制：页面变化后要等下一次读树完成才能看到，平均约半次到一次读树（约 0.35 秒）加一次按下。
- `showDiff` 只取变化通知，但没有变化时一次读也要约 350 毫秒（返回 `No UIA notifications received.`），对小窗口没有提速。
- `showDiff` 的用法有坑：每轮先普通读一次（结束监听）、再 showDiff 读一次（重新监听），25 轮里有 3 轮页面已经插入按钮，通知却一直为空，5 秒后普通读也看不到这个按钮（树停在旧状态）。一直保持 showDiff 时 10/10 正常。测试的 diff 读法因此一直保持监听。

## 用例 4：框架能力矩阵

同一组控件（文本框、按钮、复选框、下拉框）在四种框架上逐项操作，是否生效只看靶子上报：

| 操作 | Chromium | WinForms（无 DPI 感知） | WinForms（DPI 感知） | WPF |
| --- | --- | --- | --- | --- |
| 读树（4 个控件都找到） | ✔ 0.40 秒 | ✔ 0.43 秒 | ✔ 0.42 秒 | ✔ 0.40 秒 |
| invoke 按钮 | ✔ 39 毫秒 | ✔ 47 毫秒 | ✔ 34 毫秒 | ✔ 43 毫秒 |
| setValue 文本框 | ✔ 24 毫秒 | ✔ 22 毫秒 | ✔ 24 毫秒 | ✔ 38 毫秒 |
| 模拟点击按钮（窗口消息） | ✔ 8 毫秒 | ✔ 7 毫秒 | ✔ 6 毫秒 | ✖ |
| 点击文本框后 typeText | ✔ 38 毫秒 | ✔ | ✔ 43 毫秒 | ✔ 36 毫秒 |
| Toggle 复选框 | ✔ 37 毫秒 | ✔ 35 毫秒 | ✔ 33 毫秒 | ✔ 37 毫秒 |
| 展开下拉框选列表项 | ✔ 0.87 秒 | ✔ 1.26 秒 | ✔ 1.24 秒 | ✔ 0.82 秒 |
| Ctrl+A 再 Delete（组合键） | ✔ | ✔ | ✔ | ✖ |
| 截图 | ✔ 0.28 秒 | ✔ 0.20 秒 | ✔ 0.22 秒 | ✔ 0.21 秒 |

- WPF 不接受窗口消息点击（文档写明的限制），组合键也没生效：Ctrl 没被识别，文本没清空。
- WPF 下拉框展开后，同名列表项在树里出现两份，只有带 `SelectionItem` 的那份能选中。
- 下拉选择要展开、等待、再读一次树，约 0.8–1.3 秒，是矩阵里最慢的操作。
- 点击文本框后打字在你正用电脑时会等你停手（一次测到 0.55 秒、一次 1.05 秒）。
- 测试窗口打开时会抢前台。你正在打字时，按键会打进测试窗口，把核对结果弄乱：两次 Chromium 的 setValue 就是这样被误判为没生效。界面测试要在无人操作时跑。

## 用例 5：你同时在用电脑

另一个进程按固定节奏把系统鼠标来回移动 1 像素，同时对 WinForms 窗口各做 5 次 setValue 和 5 次“点击 + typeText”。整个用例约 27 秒，鼠标抖动合计约 12 秒。

| 鼠标动作间隔 | setValue（后台） | 点击 + typeText（要求安静 0.5 秒） |
| --- | --- | --- |
| 100 毫秒 | 5/5 成功，p50 27 毫秒 | 0/5，每次等约 1.03 秒后报 `USER_ACTIVE` |
| 300 毫秒 | 5/5 成功，p50 23 毫秒 | 0/5，每次等约 1.03 秒后报 `USER_ACTIVE` |
| 800 毫秒 | 5/5 成功，p50 24 毫秒 | 5/5 成功，p50 43 毫秒 |

- 后台操作（setValue）完全不受你操作电脑的影响。
- 打字类操作要求桌面安静 0.5 秒、最多等 1 秒：你每隔不到 0.5 秒就动一下鼠标时，打字永远做不成，每次白等约 1 秒。

## 用例 6：截图成本

| 窗口 | 返回图片 | 耗时 p50 / p95 | PNG 大小 |
| --- | --- | --- | --- |
| 480×360 | 462×351 | 131 / 246 毫秒 | 9.0 KB |
| 1024×768 | 1006×759 | 134 / 206 毫秒 | 13.0 KB |
| 1600×1000 | 1582×991 | 158 / 249 毫秒 | 17.5 KB |

- 截图耗时和窗口大小关系不大；返回 PNG，尺寸等于窗口大小，没有缩小。空白窗口压缩后很小，内容复杂的窗口还要补测。

## 用例 7：两个连接同时操作两个窗口

两个 cua-mcp 连接各对自己的窗口做 10 次 setValue，先依次跑、再同时跑：

| 情况 | 依次跑 | 同时跑 | 同时跑时每次 setValue p50 |
| --- | --- | --- | --- |
| 共用一个 Harness home | 1.39 秒 | 1.39 秒（一段程序跑完另一段才开始） | 23–25 毫秒 |
| 各用各的 home | 1.41 秒 | 1.66 秒（两段交替执行） | 73–75 毫秒（依次跑时 25 毫秒） |

- 同时跑没有提速：共用 home 时整段程序排队；分开 home 时单个桌面操作排队，而且互相争用让每次操作慢到约 3 倍，总耗时反而多 18%。
- 每次 `cua_run_code` 调用本身还有约 0.4 秒的固定开销（依次跑 1.4 秒里程序内部只用了 0.25–0.3 秒）。

## 用例 8：只能靠坐标的拖拽

- 在一块没有子控件的空白面板上，先截图、再按窗口千分比坐标拖拽 3 次：起点、终点偏差 4–7 像素，中间有 20–31 次移动事件。
- 一次拖拽约 0.62–0.63 秒（拖拽动作本身的节奏），截图 0.13–0.25 秒。

## 环境与稳定性

- 刚打开的页面第一次读树可能没有网页内容，Chromium 要被读过之后才开启网页无障碍。默认用 `--force-renderer-accessibility` 规避。
- Edge 偶尔整页内容一直不进控件树：30 秒里读几十次都没有，重新获取窗口对象也没用。测试在 10 秒没有内容时关掉重开一次，并用另一个 UIA 客户端（PowerShell）看同一个窗口，记进结果。
- 锁屏检测有漏洞：Windows 11 锁屏时 LogonUI 在运行，但输入桌面名仍是 `Default`；DSH 按输入桌面名判断锁屏（`DesktopSession.Locked`），于是 `sessionLocked` 报 false、操作照常放行。这时每次 UIA 动作（invoke、setValue、Toggle）固定多约 2 秒，每次还会把系统的“距上次输入”计时清零；Chromium 页面内容可能不进树或不再更新。用 `WTSQuerySessionInformation(WTSSessionInfoEx)` 的 SessionFlags 能准确判断（0 = 锁定）。
- 解锁后 LockApp 进程常常还在（线程全部挂起），不能拿它当锁屏的依据。测试用 SessionFlags 和 LogonUI 判断，锁屏时跳过界面用例，每条结果记录 `desktop.locked`、`desktop.idleMs`。
- `cua-mcp` 的 Harness home 放在 `D:\` 时，默认的 workspace-write 沙箱给工作目录授权失败（`SetNamedSecurityInfoW` 拒绝访问），所以放到 `%LOCALAPPDATA%\dsh-cua\home`。
- MCP 连接启动约 1.0–1.2 秒。
- 授权：Edge 应用窗口有独立的应用 ID（形如 `MSEdge.127.0.0.1_/form.edgeXXXX.Default`），原生靶子是独立的 `dsh-cua-fixture.exe`；测试只申请这些，其他应用一律拒绝授权。

## 测试机对照（2026-12-17 下午）

测试机：VMware 里的 Windows 11 企业评估版 26300.9457，8 核 16 GB，2560×1440、150% 缩放，只跑测试本身。原版和 plus-0.1.0 按 ABBA 交替各跑 3 轮、8 个用例；下表是原版的中位数（宿主机 1–3 次，测试机 3 次），测试机原版的最近一次结果在 `results/baseline-vm/`。

| 指标（原版） | 宿主机 | 测试机 |
| --- | --- | --- |
| 小页面读一次树（动态按钮页） | 381 毫秒 | 75 毫秒 |
| WinForms / WPF 窗口读树 | 413 / 343 毫秒 | 110 / 107 毫秒 |
| 100 行列表读树 | 557 毫秒 | 316 毫秒 |
| 1000 / 3000 行列表读树（上限 10000） | 1.48 / 4.65 秒 | 2.53 / 7.48 秒 |
| 50 字段 setValue 总耗时 | 1.75 秒 | 1.20 秒 |
| 截图（1024×768 窗口） | 169 毫秒 | 115 毫秒 |

- 宿主机上读树约 0.3 秒的“固定开销”在测试机里基本没有（75–110 毫秒），网页、WinForms、WPF 都一样，所以它主要来自宿主机环境，不是 DSH 代码本身。下一步在宿主机上找原因。
- 大树反过来是测试机慢：每 1000 个元素约 0.9 秒，宿主机约 0.4 秒，虚拟化下跨进程调用更贵。
- plus-0.1.0（本地重新编译、代码未改）与原版一致：稳定的指标比值在 0.95–1.03；反应延迟这类抖动大的指标在 0.9–1.2 之间来回，没有一致方向。
- `typeText` 填 50 个字段偶发出错，两边都有：6 次里原版 1 次、plus 2 次。其中一次 50 个字段里有 7 个没收到完整的值，另外两次在填写途中报错退出（当时没留完整输出，`harness/ab.mjs` 已改为保存）。要单独排查。

## 第一轮优化与复测（2026-12-17）

针对上述三项问题，在 `upstream/computer-use/cua-windows/` 完成了三笔独立修复与单元测试补齐（`Protocol.Tests.csproj` 累计 **1566/1566** 全通过），并在宿主机与测试机完成前后对照和全量回归：

### 1. Win11 锁屏检测修复与 SessionId 热点消除（`5a8379f`）

- **补充根因**：Win11 默认锁屏先显示现代锁屏幕布（`LockApp`），此时输入桌面名仍为 `Default`；只有跳过幕布直达 Winlogon 密码页（例如测试机首次配置 `dsh-cua-setup.cmd` 设置了 `NoLockScreen=1`）时 `OpenInputDesktop` 才会返回 `ERROR_ACCESS_DENIED (5)`。此外，`DesktopSession.Locked()` 每次新建 `Process.GetCurrentProcess().SessionId`，在 `net48` 下触发全系统进程快照，宿主机单次耗时约 15.5 毫秒。
- **改动**：`Win32.cs` 将 `WTSQuerySessionInformation` 显式设为 `CharSet.Unicode` 并定义精确的 `WTSINFOEXW`（232 字节，`SessionState` 偏移 12、`SessionFlags` 偏移 16）；`DesktopSession.cs` 改用 `WTS_CURRENT_SESSION (-1)` 优先查 `WTSSessionInfoEx (25)`（兼容 Win7/2008R2 标志反转、异常回退 `WTSConnectState (8)`、始终 `WTSFreeMemory`），同时保留 `OpenInputDesktop` + `"Default"` 检测覆盖 UAC 安全桌面与独立屏保，严格维持 `true / false / null` 三态与 fail-closed 语义。
- **测试机（Win11 26300）三态对照**（临时置 `NoLockScreen=0` 复现 Win11 默认锁屏幕布，靶子为 WinForms `dsh-cua-fixture.exe`，测完已还原 `NoLockScreen=1`）：

| 阶段 / 系统实测状态 | 操作 | 原版 DSH（0.3.0-rc.2） | `dsh-cua-plus`（`5a8379f`） |
| --- | --- | --- | --- |
| **解锁态**（`Default`, `flags=1`, `LogonUI=false`） | `getCapabilities` / 5 项操作 | `sessionLocked: false` (39 ms)；5 项全通过 | `sessionLocked: false` (17 ms)；5 项全通过 |
| **Win11 默认锁屏态**（`Default`, `flags=0`, `LogonUI=true`, `LockApp=true`） | `getCapabilities`<br>`listApps` / `setValue` / `invoke` / `getState` / `screenshot`<br>靶子状态 / `idleMs` | **误报 `sessionLocked: false`** (22 ms)<br>全部放行（13 / **2024** / **4045** / **2150** / 102 ms）<br>靶子被改写，`idleMs` 被清零（140453 → 3296 ms） | **准确 `sessionLocked: true`** (7 ms)<br>全部 **`SESSION_LOCKED`**（23 / **15** / **15** / **14** / **14** ms）<br>靶子零改动，`idleMs` 正常递增（3296 → 4500 ms）；新连接同报 `true` |
| **VNC 解锁恢复态**（`Default`, `flags=1`, `LogonUI=false`, `LockApp=true` 挂起） | 同连接与新连接验证 | — | 立即恢复 `sessionLocked: false` (11 ms)，5 项操作全部通过，不受挂起 `LockApp` 影响 |

### 2. 宿主机读树 ~350 毫秒固定开销定位与消除（`30735e2`）

- **根因更正**（更新上节判断）：宿主机额外 300–350 毫秒固定开销**并非第三方软件拖慢 UIA**（宿主机纯 UIA 读小窗口仅 4–44 毫秒），而是 `net48` 下 `DesktopWindows.ResolveWindow` 对桌面全部其他可见顶层窗口逐一调用 `Process.GetProcessById(pid).ProcessName`，每次触发 `NtQuerySystemInformation(SystemProcessInformation)` 枚举全机进程与线程（宿主机 ~650 进程 / 17,400 线程 × ~20 窗口 ≈ 330–365 毫秒；干净测试机窗口与进程少，因此未显现）。
- **改动**：移除热路径 `Process.ProcessName` 与 `Process.SessionId`，直接复用已打开的 `PROCESS_QUERY_LIMITED_INFORMATION` 句柄调用一次 `QueryFullProcessImageNameW` 经 `Path.GetFileNameWithoutExtension` 提取进程名；`DesktopWindows.Observe` 将多窗口 `SHGetPropertyStoreForWindow` 合并为单次 STA 批量调用；`Applications.CurrentSession` 改用 `ProcessIdToSessionId`。
- **宿主机只读前后对照**（662 进程 / 17,378 线程 / 20 可见顶层窗口；真实 `dsh-cua-windows.exe` 私有管道读取已有 8 行微信窗口，p50 / mean）：

| 指标（宿主机只读） | 优化前（`5a8379f`，已除 SessionId 热点） | 优化后（`30735e2`） | 提速 |
| --- | --- | --- | --- |
| `DesktopWindows.Observe`（20 窗口微基准） | 370.00 / 361.70 ms | **1.87 / 2.20 ms** | **198×** |
| ├ `ProcessName` / `Image+ProcName` | 364.11 / 354.05 ms | **0.39 / 0.41 ms** | **934×** |
| └ `ReadWindowAumid`（STA + COM） | 4.28 ms | **0.21 ms** | **20×** |
| `listApps`（14 应用，完全一致） | 331.16 / 326.55 ms | **2.19 / 2.74 ms** | **151×** |
| `listWindows` | 292.20 / 298.85 ms | **3.00 / 2.82 ms** | **97×** |
| `getState`（8 行窗口） | 330.05 / 334.70 ms | **9.71 / 9.98 ms** | **34×** |
| `getState(showDiff: true)` | 320.76 / 317.98 ms | **10.08 / 10.21 ms** | **32×** |

### 3. 表单 `typeText` 偶发丢字/报错根因修复与后台输入加固（`28ecffd`）

- **根因**：并非 `typeText` 本身丢字符或安静期触发（所有失败样本 `userActiveRetries=0`），而是 Chromium/Edge 的 `ScrollItem.ScrollIntoView` 触发异步 60Hz 平滑滚动且 UIA `BoundingRectangle` 延迟同步，紧随其后的 `click(elementId)` 读到过时或滚动中途坐标——坐标仍在窗口外时直接报 `INVALID_ARGUMENT: Coordinates must be inside the observed window`，落在空白表单或下方字段时则导致失焦空值或跨字段串字。原版与未改代码在测试机累计复现 6/14（43%）失败。
- **改动**：`ScrollSettling.cs` + `AccessibilityActions.cs` 在 `ScrollItem.ScrollIntoView` 后做短轮询稳态等待（已在窗内未移位 0ms 快放行，否则等中心入窗且连续两帧四边变化 ≤1px，上限 450ms）；`WindowState` 记录 `LastScrollTick`（涵盖 `ScrollItem.ScrollIntoView`、`Scroll.*`、`scroll()`），`ResolvePointerTargetAsync` 在滚动后 500ms 窗口期或首采越界时做同样稳态确认（无滚动的普通点击保持零开销快路径）；`InputFocus.cs` + `Input.cs` 保护已有子控件焦点免冗余 `SetFocus(window.Handle)`，并校验 `PostMessage` 返回值及时抛出 `WINDOW_CHANGED` / `INPUT_BLOCKED`。
- **测试机专项验收与全量 8 用例回归**（保持 `01-form-fill.test.mjs` 原版不变）：
  - **10 轮连续 `01-form-fill.test.mjs` 专项**：**10/10 全通过（0 失败）**，500/500 字段全部精确一致（每轮 `via={"input":482,"change":49}`，`retries=0`）；10 轮中位数：`setValue` 1275.9 ms，`typeText` 3822.7 ms（其中 `scrollIntoView` 11.8 ms、`click` 43.4 ms 含滚动窗口期 1 帧确认、**`typeText` 自身从 ~14.0 ms 降至 8.9 ms**）。
  - **全量 8 用例回归（23/23 全通过，0 失败）对比 `results/baseline-vm/` 原版基线**：

| 用例 | 核心指标 | 原版 VM 基线 | 优化后 `plus`（`28ecffd`） | 说明 |
| --- | --- | --- | --- | --- |
| `01-form-50-setValue` | totalMs / op.p50 / 正确数 | 1151 / 15.5 ms / 50 | **1149 / 15.8 ms / 50** | 持平 |
| `01-form-50-typeText` | totalMs / op.p50 / 正确数 | 2261 / 37.1 ms / 50（43% 失败） | **3790 / 63.1 ms / 50**（含专项 11/11 全过） | 彻底消除滚动点击竞态 |
| `02-list-100 / 1000 / 3000` | readMs / invokeMs | 310/35, 2470/24, 7516/32 | **306/50, 2552/36, 7430/32** | 全部通过，大树持平 |
| `03-dynamic-500 / 3000` (full/diff) | read.p50 | 73 / 79 / 73 / 71 ms | **72 / 73 / 67 / 69 ms** | 均略快 |
| `04-matrix-chromium` | 生效 / read / click / click+type | 9/9 / 79 / 28 / 33 ms | **9/9 / 75 / 36 / 31 ms** | 全生效，无回归 |
| `04-matrix-winforms` / `dpi` | 生效 / read / click / click+type | 9/9 / 110 / 7 / 26(25) ms | **9/9 / 112(106) / 8(7) / 18(15) ms** | 普通 click 无开销，打字快 **31–40%** |
| `04-matrix-wpf` | 生效 / read / click+type | 7/9 / 104 / 17 ms | **7/9 / 110 / 21 ms** | 与原版能力边界一致 |
| `05-user-active` (800ms) | setValue / typing 成功与 p50 | 5/5 & 5/5 (29 ms) | **5/5 & 5/5 (21 ms)** | 后台打字快 **28%** |
| `06-screenshot` (480/1024/1600) | ms.p50 | 100 / 110 / 123 ms | **110 / 116 / 123 ms** | 波动范围内 |
| `07-parallel` (shared / sep) | seq / par | 612/603, 587/1043 ms | **574/595, 560/1014 ms** | 全面略快 |
| `08-drag` | dragMs / maxOff | [663, 637, 642] ms / 7 px | **[674, 655, 659] ms / 7 px** | 精度一致 |

- **测试机运维备注**：隔离测试机原 Win11 默认账户锁定策略（`Lockout threshold=10 / duration=10min`）在高频 `vmrun` 复现中偶发 4625/4740 导致 10 分钟冷却，已通过 `net accounts /lockoutthreshold:0`（`Never`）解除。

## 第二轮优化与复测（2026-12-18）

### P0-1. 大控件树读树批量预取与三档分流（用例 2）

- **根因定位（只读微基准拆解）**：在测试机 3000 行列表（6025 节点）7428.2 ms 中，**98.7%（7331.0 ms）花在 `TreeScope.Element` + `TreeWalker.ControlViewWalker.GetFirstChild / GetNextSibling` 的逐节点跨进程 COM RPC**（12,049 次 × ~0.61 ms）；`GetRuntimeId` 仅占 21.6 ms（0.3%）、`RequestContext.Ax` Timer 仅占 34.6 ms（0.5%，批量预取后降至 0.0 ms）、`TextPattern` 仅命中 `Document` 等 3–5 个节点（~48 ms，协议必需）。
- **跨框架等价性与 10,000 行压力验证**：同窗口逐行比对 Chromium（100 / 1000 / 3000 / 10,000 行及闭合/展开 ComboBox）、WinForms、WinForms-DPI、WPF（含展开 ComboBox 双份项），`TreeScope.Element | TreeScope.Subtree` 与 `ControlViewWalker` 输出 100% 逐行一致且保留活元素 `InvokePattern` / `BoundingRectangle`；10,000 行（20,025 节点）下 `maxElements=2000` 仍快于原版（1.49s vs 2.55s），`maxElements=10000` 从 11.33s 降至 1.44s（7.9×）；同时证实 `maxDepth=1/2` 必须分流避免多余全树抓取。
- **改动**：新增 `AccessibilityTreeRead.cs`（含可测策略/遍历/回退 seam 与零 LINQ `FormatRuntimeId`，`WindowNotifications.Id` 统一复用）并接入 `Accessibility.cs`（不动 `AccessibilityTraversal.cs`、`Dispatchers.cs`、`AccessibilityActions.cs`、`PatternActions.cs`）：
  - `maxElements <= 32 || maxDepth <= 1` 保持 `ElementWalker`（窄探针可逐节点取消且不固定整窗子树缓存）；`maxDepth == 2` 用 `Element | Children`；其余走 `Element | Subtree` + `RuntimeIdProperty` 缓存；
  - 预取遇 `ElementNotAvailableException` / `COMException` / `InvalidOperationException` 且 `target.IsCurrent` 时透明回退 `ElementWalker`（绝不屏蔽窗口消失、`OperationCanceledException`、`AX_TIMEOUT` 或 `OutOfMemoryException`）；单节点 `CachedChildren` 不可用时就地回退活节点遍历且不丢缓存兄弟；
  - `showDiff: true` 调整为先 `notifications.Begin(plainRoot, ...)` 再拉子树缓存，避免窗口期漏事件；保留 `BoundingRectangleProperty` 缓存供 `ObservedCenter` 动画使用。
  - 已知权衡：单窗在 `maxElements > 32 && maxDepth >= 3` 下，`app.Snapshots[selected]` 持有预取元素会连带引用该窗最近一次完整预取子树，直至下次 `getState` 覆盖或断开释放（每窗至多 1 份，有界无泄漏）。
- **测试机 ABBA（3 轮）与全量 8 用例回归（23/23 全通过，0 失败）**：

| 用例 | 指标 | 原版 `native`（VM 中位数） | 优化后 `plus-p0-1` | 比值（B/A）/ 提速 |
| --- | --- | --- | --- | --- |
| `02-list-100` | 读树 / 整次调用 | 303 / 344 ms (6) | **55.1 / 96.4 ms** (4) | **0.18 (5.5×)** / **0.28 (3.6×)** |
| `02-list-1000` | 读树 / 整次调用 | 2532 / 5095 ms (6) | **189 / 403 ms** (4) | **0.07 (13.4×)** / **0.08 (12.6×)** |
| `02-list-3000` | 读树 / 整次调用 | 7176 / 9704 ms (6) | **579 / 1139 ms** (4) | **0.08 (12.4×)** / **0.12 (8.5×)** |
| `03-dynamic-500 / 3000` (full/diff) | 读树 p50 / 反应 p50 | 74–78 / 71–133 ms | **38–40 / 41.9–80.2 ms** | 读树 **2×**，反应降 **34–41%** |
| `04-matrix-chromium` | 读树 / 生效项 | 79 ms / 9/9 | **43 ms / 9/9** | **1.8×**，无回归 |
| `04-matrix-winforms / dpi` | 读树 / 生效项 | 110 / 110 ms / 9/9 | **94 / 91 ms / 9/9** | 快 **15–17%**，无回归 |
| `04-matrix-wpf` | 读树 / 生效项 | 107 ms / 7/9 | **80 ms / 7/9** | **1.3×**，能力边界一致 |
| `01-form-50-setValue` | 总耗时 / 正确数 | 1198 ms / 50 | **1022 ms / 50** | 快 **15%** |
| `01-form-50-typeText` / `05` / `06` / `07` / `08` | 回归结果 | 全部通过 | **全部通过（23/23）** | 无回归 |

### P0-2. `showDiff` 空通知 O(1) 快路径与交替模式复核（用例 3）

- **问题实测与交替模式复核**：
  - 即使经过 P0-1 提速，`showDiff: true` 在无任何 UIA 通知时仍执行完整子树预取与序列化再整棵丢弃：测试机基线空读中位数为小动态页 `38–40 ms`、`list-100` `55 ms`、`list-1000` `190 ms`、`list-3000` **`641 ms`**。
  - 校准 `harness/probe-diff-rounds.mjs`（对齐 `confirm-${round}`、过滤 `ChildRemoved` 并返回失败退出码）后，在测试机（Edge `159.0.4402.55`，与宿主机同版本）覆盖 `plus-p0-1` 与原版 `native` 对 7 组交替压力场景（标准 toggle、50ms 短延迟、变化中途 toggle、关闭 `--force-renderer-accessibility`、遮挡窗口、每轮 10 次连续 `Stop`/`Begin` 共 2000 次 Subtree 拆装、1000 行大页、`toggle + invoke(confirm)`）实测 **430/430 轮零失败**；遵循无复现不猜测修改原则，保持 `WindowNotifications.Stop()` 原生命周期不动，避免监听泄漏风险。
- **改动**：新增 `DiffFastPath.cs`（`WindowMetrics` / `SnapshotBaseline` / `DiffReadState` / `DiffFastPath.TryReuseBaseline`），在 `NotificationBuffer.cs` 抽出 `NotificationBatch.EmptyMessage`，在 `AccessibilityTreeRead.cs` 抽出 `RequireRuntimeId` 并在 `Retain` 折叠过滤前采集真实 depth-0 `TreeReadOutcome.RootRuntimeId`，在 `Windows.cs` 增加单调递增 `WindowState.ScrollGeneration`，并在 `Accessibility.cs` 接入：
  - 仅在同时满足全部 6 条门禁 + 未滚动/不在 500ms 平滑滚动稳态窗时跳过 `Walk`，签发新 `snapshotId`、只读复用 `previous.Elements`、刷新 `notifications.LastSnapshot`，并照常执行 `after` 几何复核、`DesktopSession.RequireInteractive()` 与 `Windows.DescribeAll(...)`；
  - 截断基线（`Complete == false`）、通知溢出（`Notices == null`）、任一选项变更、窗口缩放/DPI 变更、滚动或根 `RuntimeId` 变化均保守回退完整遍历；根消失/缺失 ID 照常抛 `STALE_SNAPSHOT`，取消与 `AX_TIMEOUT` 绝不吞错。
- **测试机专项验证（`harness/probe-diff-fastpath.mjs` + `probe-diff-rounds.mjs`）**：
  - **大列表空 `showDiff`（20 次连续空读中位数，与 P0-1 对照）**：`list-100` `55 → 9 ms`（**6.1×**）、`list-1000` `190 → 10 ms`（**19×**）、`list-3000` `641 → 9 ms`（**71×**，较原版 `native` 7176 ms 快 **~800×**），全尺寸稳定 O(1)；连续 20 次快路径后直接 `invoke(item-90 / 990 / 2990)` 全部成功（21–34 ms）；
  - **门禁与语义**：截断基线与 `details` 变更均正确回退完整树；连续 6 次空快路径后 `ChildRemoved (previous ID ...)` 精确保留；
  - **3 秒零休眠紧循环 CPU/饥饿检查**：`266` 次读（`264` 次空读，`p50=11 ms`），`reactionMs = 63 ms` 零事件饥饿，`dsh-cua-windows` 占用 `1031 ms` CPU（33.2% 单核 / ~4.1% 整机），`msedge` 占用 `969 ms` CPU；
  - **交替模式回归**：`probe-diff-rounds.mjs 25 toggle,continuous` 均 **25/25** 通过（空读 `p50 = 9 ms`）。
- **测试机用例 3 三轮 ABBA 与全量 8 用例回归（23/23 全通过，0 失败）**：

| 用例 | 指标 | 原版 `native`（VM 中位数） | 优化后 `plus-p0-2` | 比值（B/A）/ 提速 |
| --- | --- | --- | --- | --- |
| `03-dynamic-500-diff` | 读树 p50 / 反应 p50 | 79 / 121 ms (6) | **10 / 58.7 ms** (4) | **0.13 (7.9×)** / **0.48 (降 52%)** |
| `03-dynamic-3000-diff` | 读树 p50 / 反应 p50 | 76 / 122 ms (6) | **11 / 81.9 ms** (4) | **0.14 (6.9×)** / **0.67 (降 33%)** |
| `03-dynamic-500-full` | 读树 p50 / 反应 p50 | 83 / 79.8 ms (6) | **46 / 59.8 ms** (4) | **0.55 (1.8×)** / **0.75** |
| `03-dynamic-3000-full` | 读树 p50 / 反应 p50 | 75 / 66.1 ms (6) | **42 / 38.1 ms** (4) | **0.56 (1.8×)** / **0.58** |
| `02-list-100 / 1000 / 3000` | 读树 | 303 / 2532 / 7176 ms | **64 / 236 / 578 ms** | 保持 P0-1 收益 |
| 全量 8 用例（`01`–`08`） | 回归结果 | 全部通过 | **全部通过（23/23）** | 无回归 |

### v0.2.0（P0-1 + P0-2）最终提交版全 8 用例 × 3 轮成对 ABBA 验收（`6e668bf`）

- **被测对象**：原版 `native`（DSH `0.3.0-rc.2`）vs 最终提交版 `plus-0.2.0-p0`（`6e668bf`，`dsh-cua-windows.exe` `sha256=A1D0323BE24785E3`），测试机 VMware Win11 同批次 3 轮交替 ABBA（每轮全跑用例 `01`–`08` 含模拟键鼠的用例 5，共 23 项测试/轮）。
- **稳定性（3 轮 × 23 项 = 各 69 项）**：
  - 原版 `native`：**67/69（2 轮失败）**，单轮耗时 `207s / 203s / 255s`（第 2、3 轮均在 `01-form-50-typeText` 复现滚动点击竞态失败，中位正确数降至 45/50，第 3 轮卡至 52.8s）；
  - `plus-0.2.0-p0`：**69/69（100% 零失败）**，单轮耗时稳定在 **`183s / 183s / 182s`**。

| 用例 | 指标 | 原版 `native` (A, 3 轮) | `plus-0.2.0-p0` (B, 3 轮) | 比值 (B/A) / 变化 |
| --- | --- | --- | --- | --- |
| `01-form-50-setValue` | 总耗时 / 每字段 p50 / 正确数 | 1167 / 15.9 ms / 50 | **980 / 15.5 ms / 50** | **0.84（快 16%）** |
| `01-form-50-typeText` | 总耗时 / 每字段 p50 / 正确数 | 2113 / 34.7 ms / 45 *(3 轮败 2 轮)* | **3971 / 65.9 ms / 50** *(3/3 全过)* | 彻底消除滚动竞态 |
| `02-list-100` | 读树 / 整次调用 / 按下 | 314 / 358 / 37.9 ms | **52.9 / 90.1 / 32.2 ms** | 读树 **5.9×** / 调用 **4.0×** |
| `02-list-1000` | 读树 / 整次调用 / 按下 | 2460 / 4912 / 26.4 ms | **195 / 419 / 24.8 ms** | 读树 **12.6×** / 调用 **11.7×** |
| `02-list-3000` | 读树 / 整次调用 / 按下 | 7175 / 9636 / 25 ms | **513 / 1029 / 23.3 ms** | 读树 **14.0×** / 调用 **9.4×** |
| `03-dynamic-500-full` | 读树 p50 / 反应 p50 | 70 / 81.4 ms | **40 / 52.6 ms** | 读树 **1.8×** / 反应 **降 35%** |
| `03-dynamic-500-diff` | 读树 p50 / 反应 p50 | 75 / 139 ms | **10 / 56.6 ms** | 读树 **7.5×** / 反应 **降 59%** |
| `03-dynamic-3000-full` | 读树 p50 / 反应 p50 | 72 / 72.8 ms | **39 / 46.4 ms** | 读树 **1.8×** / 反应 **降 36%** |
| `03-dynamic-3000-diff` | 读树 p50 / 反应 p50 | 71 / 135 ms | **9 / 54.4 ms** | 读树 **7.9×** / 反应 **降 60%** |
| `04-matrix-chromium` | 读树 / 生效项 | 80 ms / 9/9 | **44 ms / 9/9** | **1.8×** |
| `04-matrix-winforms` | 读树 / 生效项 | 111 ms / 9/9 | **96 ms / 9/9** | **0.86（快 14%）** |
| `04-matrix-winforms-dpi` | 读树 / 生效项 | 106 ms / 9/9 | **98 ms / 9/9** | **0.92（快 8%）** |
| `04-matrix-wpf` | 读树 / 生效项 | 101 ms / 7/9 | **80 ms / 7/9** | **1.3×**，边界一致 |
| `05-user-active-100/300` | `setValue` 成功 / 打字等待 p50 | 5/5 / 1035, 1031 ms | **5/5 / 1034, 1026 ms** | 1.00（一致） |
| `05-user-active-800` | `setValue` / 打字成功 / 打字 p50 | 5/5 / 5/5 / 28 ms | **5/5 / 5/5 / 16 ms** | **0.57（快 43%）** |
| `06-screenshot` (480/1024/1600) | 截图 p50 | 111 / 108 / 125 ms | **104 / 111 / 120 ms** | 持平（P1-1 待优化） |
| `07-parallel-shared` | 依次 / 同时 | 572 / 585 ms | **470 / 540 ms** | **0.82 / 0.92** |
| `07-parallel-separate` | 依次 / 同时 | 577 / 999 ms | **489 / 951 ms** | **0.85 / 0.95**（P1-2 待优化） |
| `08-drag` | 拖拽 / 最大偏差 | 651 ms / 7 px | **640 ms / 7 px** | 0.98，精度一致 |

- **同批次大列表空 `showDiff` 与 3 秒紧循环复核（`harness/probe-diff-fastpath.mjs`）**：
  - `list-100 / 1000 / 3000` 连续 20 次空读中位数分别为 **`11 / 10 / 9 ms`**（p95 `13 / 13 / 12 ms`，3000 行较原版 7175 ms 约 **797×**），跨快路径 `invoke` 全部生效；
  - 截断基线、选项变更、`ChildRemoved (previous ID ...)` 保留均 100% 通过；
  - 3 秒零休眠紧循环：`318` 次读（`316` 次空读，`p50=9 ms`），`reactionMs = 57 ms` 零事件饥饿，`dsh-cua-windows` CPU 占 `703 ms`（单核 22.8% / 8 核整机 ~2.9%）。

## 第三轮优化与验收：v0.2.1 窄预算读树与纯原生 COM 内存治理（2026-12-22，`4971c7c`）

### 背景与双 P0 根因

- **P0-A（窄预算过量预取）**：v0.2.0 在 `maxElements=33` 或 `maxDepth=3` 等窄预算下先预取完整 `Subtree`（6025 节点）再截断输出，3000 行 Edge 列表 `N33`、`D3` 分别退化至约 `501.7 ms`、`482.0 ms`；同时存在 WinForms 延时通知漏变化与 Edge 文本选区瞬态误报问题。
- **P0-B（托管 UIA 原生堆持续增长）**：三窗连续 150 次 `N33` 私有内存曾增 `+312.6 MiB`，反复整读大窗默认原生堆后半段约增 `+0.875 MiB/读`；阶段 B 诊断进一步锁定旧式 `ElementWalker` 在 60s `D3`（1015 读）下存在 `+52.233 KiB/s` 默认堆漂移（伴随 `uia 80B: +4064`、`all 48B: +4060`、`combase 24B: +4089`），而 60s 纯空闲为 `-3.417 KiB/s`。

### 提交链（`064a2dc..4971c7c`，共 8 笔提交）

1. `2ef5e3a`：在预取前实施有界预算读树分流与受限瞬态回退白名单（`RPC_E_SERVERCALL_RETRYLATER` / `UIA_E_ELEMENTNOTAVAILABLE` + 窗口/取消守卫）。
2. `c8030fa`：新增 `ActionGeneration`（仅操作后首个空 `showDiff` 实时直读树）、`TextSelectionVerify`（有界只读复核与非密码精确偏移回退，不重放 `Select()`）及 `BulkMinimum=256` 配合绑定窗口代次的 `ObservedTreeHint`。
3. `125e9c9`：在保留旧路径默认的前提下新增原生 COM UIA 适配器与引用计数 `SnapshotResources` 所有权模型。
4. `bfc412c`：跳过 `RuntimeId` 为空的幽灵子节点，避免破坏树遍历。
5. `5fa1c34`：在 `ComUiaClient.Create()` 中先初始化 `AutomationElement.RootElement` 以注册默认 Win32/WinForms 客户端代理。
6. `99ddb91`：全链路读树与实时操作切换至纯原生 COM UIA，移除旧托管读树链。
7. `14663fe`：优化 COM 互操作、`SAFEARRAY` 解析与树格式化热路径。
8. `4971c7c`：树遍历热路径改为原始 COM 指针虚表派发（`ComRawUia`，零每节点 RCW，在 MTA 执行器内以 `IUnknown::Release` 确定性归还全部元素与临时数组）。

### 隔离测试机统一 Gate-B（G1–G8）实测（`4971c7c`，43 份封存回执）

环境：VMware Win11 企业评估版 `10.0.26300`，8 核 16 GB，`Edge 159.0.4402.72`，`UIA 7.2.26100.9949`，`CLR 4.8.9345.0`，`DSH 0.3.0-rc.2`；`Protocol.Tests.csproj` Release 通过 **`2474`** 项检查（含真实 Win32 `SafeArrayCreateVector` 与 CCW 虚表派发检查）；`CuaWindows.csproj` Release `win-x64` 发布零 CS 警告（仅既有 `System.Text.Json 11.0.0` `NU1903` 提示）；离线诊断测试 `77/77` 通过。封存目录：`bench/results/runs/phase-b-20261222-4971c7c/`。

| 门槛 | 自动化状态 | 关键回执与实测指标 |
| --- | --- | --- |
| **G1** 预算与语义 | `pass` | `2474` 项检查，`excessive: []`；`mini`: `p0diag-d5a5c126-e23e`（`N33=0.951`、`D3=0.975`、`delta3=0.0625 MiB`），`probe`: `p0diag-61c89b05-d482` |
| **G2** 窄读速度 | `pass` | 12/12 独立候选服务通过：`edge3000/n33` `111.53 / 124.04 ms`（`N33/N32=0.994`），`d3` `22.68 / 25.72 ms`（`D3/D2=1.090`），`edge100/1000/3000` `n256/n512` 为 `1.008 / 0.952 / 0.987` |
| **G3** 窄读长稳 | `review` *(已接受)* | `n33-300`（`p0diag-0fa80256-9f27`）`+0.89 / +1.21 / +0.32 MiB`、`d3-300`（`p0diag-bb3fe30c-94eb`）`+0.71 / +0.76 / +0.05 MiB`、`d3-3m`（`p0diag-456a1c65-dadd`，3180 读）斜率 `-2.56e-8 MiB/读`；探针轮 `n33-3m`（`p0diag-271e3496-5c42`，1206 读）默认堆降 `-0.111 MiB` |
| **G4** 整树与默认 | `pass` | 正式双服务：`full p50=550.96 / p95=623.46 ms`、`default p50=474.21 / p95=529.12 ms`、`truncated (10k) p50=1588.21 / p95=1681.57 ms`（另 `g4-speed` `p0diag-ea648e57-693e`：`full 540.41 / 554.64 ms`） |
| **G5** 空差分 | `pass` | `p50=10.21 ms / p95=12.15 ms`（`probe`: `p0diag-4d61b3cd-5747`），100/100 空帧，零重跑，`item-2991` 确认 1 次 |
| **G6** 变化与操作 | `invalid` *(已接受)* | `safety` 2/2、`g6-negatives` 3/3（溢出 `p0diag-f2208de6-f7e4`、撤权 `p0diag-3d9f2360-0d76`、取消 `p0diag-f24fc3a4-2a34`）、`extra-form/main`（`p0diag-85efd0b7-e39d`）、`extra-connections` 2/2（`p0diag-7b8555b7-ee8d`、`p0diag-344c9d87-8cbd`）全过，`failures: []` |
| **G7** 宽读与原生增长 | `review` *(已接受)* | `g7-census --deep`（`p0diag-881a69c5-fff3`）`maxBlock=0.0006 MiB`、`maxCrossover=0.0110 MiB`、`maxOtherHeaps=0`、`max80B=0`、`acquired/released=600910/600907`；`g7-soak --probe`（`p0diag-7efc3287-824b`）三段斜率全负（`-0.000631 / -0.000184 / -0.000408 MiB/读`）、`privLast150=-23.109 MiB`、`idle=93.0 MiB` |
| **G8** 生命周期 | `pass` | `parity`（`p0diag-d4f63268-2259`）四框架零语义差异（`comReads=15 / legacyReads=0 / fallbacks=0`）；`diff-multi`（`p0diag-32e7b630-5fc9`）`emptyCount=100`（`13.90 / 17.24 ms`），`survivedDeltaMiB=0.1818 MiB`，关窗后 `liveElements=0 / liveSnapshots=0 / acquired=released=36499` |

### 60s 漂移对照（里程碑 B2 `5fa1c34`）

- 60s 连续 `D3`：旧式 `ElementWalker`（`p0diag-78e31337-2d7a`，1015 读）为 **`+52.233 KiB/s`**（`delta80B=+4064`），纯 COM（`p0diag-bc508094-6f82`，1059 读）降至 **`+0.552 KiB/s`**（`delta80B=0`，降幅 **98.9%**）；60s 纯空闲基线分别为 `-3.417 / -3.168 KiB/s`。

### 正式接受的 3 项非硬失败项（2026-12-22 确认，不放宽自动化阈值）

1. **G3 探针轮 `n33-3m`（`p0diag-271e3496-5c42`）**：`privateMiB +0.59 MiB`（`51.20 → 51.80 MiB`）与探针日志引发的 `CLR committed +0.62 MiB`（`10.84 → 11.46 MiB`）一致，默认原生堆反降 `-0.111 MiB`、其他堆降 `-0.006 MiB`。
2. **G7 无插桩 `g7-soak`（`p0diag-85313866-5c95`）**：300 次整读在 `83.3–183.6 MiB` 间呈 CLR GC 锯齿波动，`privLast150=+10.234 MiB` 落入 `>8, ≤16` 评审区间；`replace-d1` 回落至 `121.2 MiB`，`idle` 回落至 `119.4 MiB`（较起点 `122.64 MiB` 低 `3.24 MiB`）。
3. **G6 既有 `extra-window` 3 个回执（`p0diag-e9977517-9249`、`p0diag-9f1b57be-63da`、`p0diag-aea7e4d6-4368`）**：因 `c8030fa` `ActionGeneration` 在 WinForms 延时通知到达前直接重读出最新 `Done` 截断树（无漏变化、无空轮询），触及旧脚本预期 `'notification overflow not observed'`；真实通知溢出已由 `g6-negatives/overflow`（`p0diag-f2208de6-f7e4`）独立验证通过。

## 第四轮同步与验收：v0.2.2 同步 DSH 0.3.0-rc.4 与 Windows 键鼠投递修复（2026-12-22，`9c25d104`）

### 整合与构建边界

- **合并血缘**：在 `v0.2.1`（`27155d26`）上合并 `integration/rc4-sync`（`9e3fe2cc`，纯导入官方 `dsh-v0.3.0-rc.4` / `22a53e17f6` 子树 `8b4cecfc...`），补充 `ComUiaElement.ReadNode` 离线单测（合并提交 `74540a3`，`nativeTree` = `16f5be8a10cfad47087fb2852165b6180fa70421`），随后修复 `bench/rc4/host/guest.mjs:198`（排除 `selectWindow()` 中未执行的 `found.waitControl` 字符串以免误触发首次读树等待），冻结为 `9c25d104c18855180a3e7978c7d77ba052aa9eaa`。
- **修复范围**：跨控件显式松键绑定原接收者并保护焦点；`enter`/`return` 与 `kp_enter` 按虚拟键码 + 扩展位区分；左/中/右键独立持有与逆序异常/取消/断连清理；以实际入队结果区分零入队与部分派发，杜绝误报 `dispatched: true`；接入官方临时顶层 UWP `CoreWindow` 过滤与高 DPI 截图修正。
- **隔离构建与原生单测**：`Protocol.Tests` Release **2579** 项全通过（零 CS 警告；既有 `System.Text.Json 11.0.0` `NU1903` 基线未新增）；生产未插桩 `dsh-cua-windows.exe`（`b43c2a5b...`）与 `v022-dispatch-probe` 隔离插桩构建（`4407ed0c...`）共享完全一致的 78 项源码输入，`upstream/` 不含任何故障注入开关。

### 独占 Win11 26300 / DSH `0.3.0-rc.4` 精简实机验收回执

| 类别 | 回执 | 关键结果 |
| --- | --- | --- |
| 原生冒烟 & 授权拒绝 | `12/rc4-448b7e69-5d7e`、`02/rc4-ad7946f1-1227`、`12/auth-decline-rc4-86fd96d5-6cd7` | Plus/内置均通过（内置 `patch=null`）；授权拒绝抛 `APP_ACCESS_DENIED`、弹窗 `decline`、仅 `ready` 事件 |
| 高 DPI（`10`） | `10/rc4-6b025e29-7c57` | 3 尺寸×5 图（24 PNG）、3 次拖拽最大偏差 7 px、真实变尺拒拍（`during=4`）与恢复 `[1080,501]` 通过；单屏 150% Win11 `26300` 11 形态均等尺寸，**稳态错位子项按负责人决定豁免** |
| 6 项键鼠永久回归 | `13/rc4-{70e1fc81,8b0d07f0,2d2f12e4,6f1ff8dc,5bbecf20,fcb3f893}` | `pairs` 17/17、`recipient` 9/9（首跑偶发空闲重置 `rc4-062c523e-6886` 已保留）、`buttons` 6/6、`mixed` 10/10、`normal` 9/9、`dispatch-probe` 35/35 全通过 |
| 精简功能矩阵 & 配对 `B`/`A` | `14/slim-ba-comparison.json`（`B`: `rc4-a7926d0b-46c9`, `A`: `rc4-8e193d7d-ee8f`） | `B` **20/20**（`169.7 s`）vs 内置 `A` **19/20**（`237.9 s`，`01-form-50-typeText` **44/50** 漏填 `22/24/26/39` 并合并 `25` 与 `28`，因 `A` 缺 `ScrollSettling`）；`showDiffEmpty` **838.20×**（`8.7` vs `7292.3 ms`）、`02-list-3000.read` **13.66×**（`537.5` vs `7341.3 ms`）、`probe.first3000` **12.13×**、`02-list-1000` **11.44×**、`02-list-100` **5.72×**、`listApps` **4.05×**（`1.9` vs `7.7 ms`）、`getState` **3.89×**（`1.9` vs `7.4 ms`）、`03-dynamic-500-diff` **1.77×**、`04-matrix-chromium` **1.74×**、`06`/`07`/`08` **1.02×–1.16×**；`01-form-50-setValue.total` `0.90×`（`1402.9` vs `1268.1 ms`，均 50/50）；`01-form-50-typeText.total` `0.54×`（`4144.8` 50/50 vs `2252.5 ms` 44/50） |
| `v0.2.1` COM / 有界树 / G6 | `13/v021-com-sanity-rc4-96998cab-e6d6` | `N33` `127.1 ms`、`D3` `29.0 ms`、`default` `530.8 ms`、`full` `609.4 ms`（3000 项）、`showDiff` `11.3 ms`（5/5 空）；30 次连读 `deltaWsMB=+0.25 MB`、`deltaHandles=+3`（716→719）、`deltaPrivMB=+39.4 MB`（106.98→148.30 MB）；G6 `main`/`fresh`/`geometry` 全 `pass`（`postActionFreshRead=true`） |
| UWP 临时窗口（`09`） | `09/approved/dev-mode/probe.json`、`09/rc4-3a8b7e60-463d`、`09/win11-corewindow-probe/probe.json` | 原生过滤 4/4 与真实 UWP 登记/激活/两次 `accept`/`forms` 读取/零残留清理均已验证；Win11 `10.0.26300` 上次级 `CoreWindow` 在 `request-host` 前保持 `DWM_CLOAKED_SHELL (cloaked=2, elig=false)` 且无 `visible` 事件，挂接前未遮罩瞬态捕捉记为系统边界（证据不足） |

### 显式范围说明与双轴审查

- 未启用系统输入执行 `05-user-active-100/300/800`，未执行对 `v0.2.0` 的三轮 ABBA（不宣称 `69/69`）。
- 双轴独立只读审查（`.scratch/rc4-sync/evidence/15/review-summary.json`）：规范轴 `pass-with-notes`、需求轴 `pass-with-waivers-and-exclusions`，**零阻断项**。
