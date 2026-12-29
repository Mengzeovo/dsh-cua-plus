# dsh-cua-plus

**Windows x64** · [安装与校验](#安装)

dsh-cua-plus 是 DeepSeek Harness（DSH）的 Windows 自动电脑操作后端插件。它替换内置 Windows 后端，沿用原有的操作接口、应用授权和偏好设置。停用或卸载插件即可恢复内置后端。

| 插件版本 | 支持的 DSH 版本 | 下载 |
| --- | --- | --- |
| [v0.3.1-rc.1 预发布版](https://github.com/Mengzeovo/dsh-cua-plus/releases/tag/v0.3.1-rc.1) | `0.4.0-rc.1` 或 `>=0.3.0-rc.4 <0.3.1` | [安装包](https://github.com/Mengzeovo/dsh-cua-plus/releases/download/v0.3.1-rc.1/dsh-cua-plus-0.3.1-rc.1.tgz) · [SHA-256](https://github.com/Mengzeovo/dsh-cua-plus/releases/download/v0.3.1-rc.1/dsh-cua-plus-0.3.1-rc.1.tgz.sha256) |
| [v0.3.0 稳定版](https://github.com/Mengzeovo/dsh-cua-plus/releases/tag/v0.3.0) | `>=0.3.0-rc.4 <0.3.1` | [安装包](https://github.com/Mengzeovo/dsh-cua-plus/releases/download/v0.3.0/dsh-cua-plus-0.3.0.tgz) · [SHA-256](https://github.com/Mengzeovo/dsh-cua-plus/releases/download/v0.3.0/dsh-cua-plus-0.3.0.tgz.sha256) |

**使用 DSH `0.4.0-rc.1` 时请选择预发布版。** 稳定版 v0.3.0 基于 DSH `dsh-v0.3.0-rc.4`（`22a53e17f6`），不支持该宿主。两种安装包均已包含辅助程序，无需安装 .NET SDK。

## v0.3.1-rc.1 · 快速表单与 DSH 0.4.0-rc.1 支持

本版同步了 [DSH `dsh-v0.4.0-rc.1` 的 `packages/computer-use`](https://github.com/deepseek-ai/deepseek-harness/tree/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/packages/computer-use)，保留 Plus 的 COM 读树、资源释放、`showDiff` 和键鼠投递优化。原有 `cua` 对象与单步方法仍可使用。

新增的 `cua_fast_form` 工具需要**逐任务显式启用**。它在一个已授权、可见且不在前台的独立 WinForms 窗口里，按顺序填写一个或三个空白可写文本框，逐项回读，执行一次获准的低风险按钮操作，再核对新出现的独立文本回执。

仅限非敏感任务。**不要用于付款、登录、发送、删除、签署、外部提交或不可撤回事务。** 先按原流程取得应用授权并核对窗口与控件。以下示例用于合成测试表单，`app` 和 `win` 来自本次已授权的选择，字段名、按钮名和预期回执须与实际表单一致：

```js
const id = 'trial-' + Date.now()
const report = await tools.cua_fast_form({
  enabled: true, taskId: id, appHandle: app.appHandle, windowId: win.windowId,
  field: 'textB', value: id, confirm: 'submitB', receipt: 'ok-' + id, timeoutMs: 15000,
})
inspect(report)
```

- 上例填写一个字段。填写三个字段时，在同一请求中增加 `extraFields: [{ field: 'textC', value: 'C1' }, { field: 'textD', value: 'D1' }]`。必须恰好增加两个不同的字段，且都不能和首字段重名。三个字段都就绪后才开始填写。
- 只允许 1–30 秒、最多 80 次完整观察，每次限 256 个元素、16 层。字段按可访问名称匹配；确认按钮名称仅支持 `确定`、`确认`、`校验`、`验证`、`OK`、`Confirm`、`Verify`、`submitB`、`button1`。不接受坐标、程序、路径、任意操作序列或权限参数。中止当前工具调用即可取消。
- 只使用现有授权 CUA 通道，原生写入另绑定当前窗口、连接、租约与完整快照；不使用系统输入、剪贴板或前台回退。`writes` 是尝试次数，不是收件证明。`verified` 要求写入证据、值回读、新回执、守卫解除；`unknown` 表示副作用不确定，只核对现场；`handoff` 或 `cancelled` 也不自动续跑。不能换 ID 重试。防重记录限本次代理生命周期，不是跨会话的交易幂等保证。
- 精确匹配不调用辅助模型。仅当首字段或确认按钮的精确目标缺失时，才考虑 `fieldChoices` 或 `confirmChoices` 中的两个受限候选标签。没有指定 `route` 时交回主模型，不会自动选择模型。
- 辅助判断只支持用户选择的 `huoshan/deepseek-v4.1-flash-1214` 或 `kimi-coding/k3.2-flash`（Low），还需受信宿主提供 `cuaSubscription`、允许该模型并逐任务核准。**安装插件不会自动启用辅助模型。** 每任务至多两次判断，不向辅助模型提供字段值、窗口树、句柄或可执行工具。详见源码 `fast-control/forms/task.mjs` 和 `bench/fast-control/model-route/README.md`。

**验证范围：** 发布前的功能基线 `4c896a3` 通过了 996 项离线回归。在隔离的 Windows 11、DSH `0.4.0-rc.1` 环境中，三字段合成表单的无模型复测 4/4 通过；另一次真实主模型对照中，内置后端与 Plus 各通过 2/2，均未调用辅助模型。字段齐备和第三个字段延迟出现时，耗时对比方向相反，两侧主模型请求数相同。样本不足以证明稳定提速或减少请求，也不能推断真人接管或其他应用的表现。

## v0.3.0：WinForms 后台填写与单次确认

当另一个窗口位于前台时，插件可以在已授权的独立后台窗口中填写文本、确认按钮，无需主动切换前台或移动系统指针。符合条件的控件默认使用新路径，不需要额外权限或实验开关。

| 操作 | 适用控件 | 处理方式 |
| --- | --- | --- |
| `setValue` | 可核实身份、可写的 WinForms 文本框 | 通过 UI Automation 值接口填写，不模拟键盘输入 |
| `invoke` | 支持 Invoke 的普通 WinForms 按钮 | 向按钮自身发送一次限时 `BM_CLICK`，不模拟系统鼠标点击 |

**例如，填完表单再确认：** 读取目标窗口的可访问性树，用文本框标识填写；重新读树，核对实际内容，再用新树中的按钮标识确认一次。最后检查应用的结果，`dispatched: true` 只表示已派发，不代表业务提交成功。

- **目标变化时停止。** 等待后会重新核对窗口、进程、控件、父窗口与前台归属。受保护的控件若已失效、禁用或持有键盘焦点，不执行该操作。
- **超时不补发。** 发送后如遇超时、前台或指针变化，动作可能已生效。请先观察结果，不要直接重试。应用自身仍可能打开对话框或改变焦点。
- **适用范围。** 前台操作、其他框架和不适用的控件保留原有 UIA 行为。本版没有启用自动批量提交，也不保证真人接管、WPF 或浏览器场景下的焦点行为。

**历史数据（同步前的快速表单验证）：** 2,914 项原生检查和 537 项离线回归通过，覆盖控件身份、超时、防重试和安装包清单。隔离 Win11 中的实验后端已完成一次跨进程填写、读回和确认，期间系统桌面保持前台。该实验不等于正式包的桌面验收；下方性能数据属于各节标注的历史版本。

## 相对原版的优化

所有改动均基于 `upstream` 分支原样导入的上游代码，按「一次一处、先基准后复测」推进，完整测试方法与前后对照数据见 `bench/docs/findings.md`：

1. **修复 Windows 11 锁屏检测漏判并消除 `SessionId` 热点（`5a8379f`）**
   - 原版仅凭输入桌面名是否为 `Default` 判锁，在 Win11 默认锁屏幕布（`LockApp`）下会误报未锁屏并继续放行操作；改用 `WTSQuerySessionInformationW(WTSSessionInfoEx)` 判断会话锁屏状态，保留原输入桌面名检测覆盖 UAC 安全桌面与屏保，并将热路径的 `Process.GetCurrentProcess().SessionId` 改为 `WTS_CURRENT_SESSION`。
2. **消除窗口发现热路径的进程快照开销（`30735e2`）**
   - 原版在 `net48` 下枚举桌面其他可见顶层窗口时调用 `Process.GetProcessById(pid).ProcessName`，多进程/多窗口宿主机每次读树会重复触发全机进程快照；改为复用已打开句柄直接调用 `QueryFullProcessImageNameW` 提取进程名，并将多窗口 AUMID 查询合并为单次 STA 批量调用。宿主机只读实测 8 行窗口 `getState` 从约 330 ms 降至约 9.7 ms，`listApps` 从约 331 ms 降至约 2.2 ms。
3. **修复 `ScrollIntoView` 异步滚动与元素点击竞态并加固后台输入（`28ecffd`）**
   - 原版在 Chromium/Edge 触发异步平滑滚动后立即点击元素，容易读到滚动前或滚动中途的过时坐标，导致越界报错、失焦空填或跨字段串字；为 `ScrollIntoView` 与滚动后窗口期内的元素点击补充坐标稳态等待（无滚动普通点击保持零额外开销），并在后台打字路径保护已有子控件焦点、校验 `PostMessage` 返回值。隔离测试机 50 字段表单 `typeText` 从高发失败恢复至稳定 100% 全通过。
4. **大控件树读树三档缓存预取与安全回退（`a3a40a3`，v0.2.0）**
   - 剖析实测原版 3000 行列表读树中 98.7% 耗时来自 `TreeScope.Element` 逐节点 `TreeWalker` 跨进程 COM RPC；改为三档路由（`maxElements <= 32 || maxDepth <= 1` 保持逐节点遍历、`maxDepth == 2` 预取 `Element | Children`、其余一次性预取 `Element | Subtree` 并缓存 `RuntimeIdProperty`），同时配备预取瞬态异常回退、单节点 `CachedChildren` 局部回退与 `showDiff` 先订阅后预取顺序保护。测试机 100 / 1000 / 3000 行列表读树提速 **5.9× / 12.6× / 14.0×**，Chromium / WPF / WinForms 四框架全线提速且逐行输出与原版 100% 一致。
5. **`showDiff` 空通知 O(1) 快路径与滚动安全保护（`6e668bf`，v0.2.0）**
   - 原版在 `showDiff: true` 且没有任何 UIA 变化通知时仍先完整遍历整棵控件树再丢弃；新增 `DiffFastPath` 六门禁（完整基线、可比且空批次非溢出、窗口存活、尺寸/DPI 一致、轻量 UIA 根探活校验真实 depth-0 `RootRuntimeId`）叠加单调递增 `ScrollGeneration` 与 500 ms 平滑滚动稳态保护，命中时跳过整树遍历、签发新 `snapshotId`、只读复用元素映射并照常执行锁屏与窗口描述校验。测试机小页与 100 / 1000 / 3000 行大页空 `showDiff` 均压平至 **9–11 ms**（3000 行较原版快约 **800×**），用例 3 动态按钮反应延迟降低 **59%–60%**。
6. **有界预算读树、操作后差分直读与文本选区复核（`2ef5e3a` / `c8030fa`，v0.2.1）**
   - 修复 v0.2.0 在长列表窄预算（`maxElements=33` 或 `maxDepth=3`）下先预取全子树再截断引起的耗时突增；在预取前按双预算分流（窄档走逐节点遍历、`BulkMinimum=256` 配合绑定窗口代次的有界规模提示），同时保持 `N≤33` / `D≤3` 绝不全子树预取。3000 行 Edge 列表 `N33` 由 v0.2.0 约 502 ms 降至 **`111.5 ms`**、`D3` 由约 482 ms 降至 **`22.7 ms`**（分别提速约 **4.5× / 21×**），且消除小树退化。
   - 新增操作后 `ActionGeneration` 首个空 `showDiff` 实时直读保护（避免 WinForms UIA 延迟通知漏变化，空闲空差分快路径不受影响）与有界只读 `TextSelectionVerify`（消除 Edge 文本选区瞬态误报，不重放 `Select()`）。
7. **全链路纯原生 COM UIA 读树、原始指针虚表派发与确定性内存治理（`125e9c9`–`4971c7c`，v0.2.1）**
   - 根治托管 `System.Windows.Automation` 批量预取与逐节点遍历在反复读取大窗口时的原生堆持续增长问题（v0.2.0 三窗 150 次 `N33` 私有内存曾增 `+312.6 MiB`、反复整读默认原生堆增约 `0.875 MiB/读`、旧式 `ElementWalker` 存在约 `~52 KiB/s` 漂移）。全链路切换至 Windows 原生 COM UIA（`IUIAutomation` / `BuildUpdatedCache`）并改用原始 COM 指针虚表派发（零每节点 RCW，在 MTA 执行器内以 `IUnknown::Release` 确定性归还全部元素与临时数组，初始化默认 Win32/WinForms 客户端代理并跳过空 `RuntimeId` 幽灵节点）。
   - 隔离测试机实测（`Edge 159.0.4402.72`，43 份封存回执 + `2474` 项原生单测）：`g7-census` 深度堆普查五类预算最大净增 **`0.0006 MiB`**、多窗交叉最大 **`0.0110 MiB`**、80B 特征泄漏块归零（`max80B=0`）、COM 所有权计数 100% 归还；60s 连续 `D3` 默认堆漂移从 `+52.233 KiB/s` 降至 **`+0.552 KiB/s`**（降幅 **98.9%**）；300 次 6025 节点整读探针三段默认堆斜率全为负（`-0.000631 / -0.000184 / -0.000408 MiB/读`），默认堆基线水位从 `9.52 MiB` 降至 `4.56 MiB`；完整保留整树读取（`full p50=551.0 ms`、`default p50=474.2 ms`）与空 `showDiff`（`p50=10.2 ms`）加速及四框架语义等价。
8. **同步 DSH `0.3.0-rc.4` 与修复 Windows 键鼠投递（`74540a3` / `9c25d10`，v0.2.2）**
   - 合并官方 `dsh-v0.3.0-rc.4`（`22a53e17f6`）与 v0.2.1 纯原生 COM 读树实现，保留全部五项既有优化并补充 `ComUiaElement.ReadNode` 离线单测（`Protocol.Tests` Release **2579** 项全通过）。
   - 修复后台键鼠持有与投递边界：显式松键绑定按下时的原接收控件（移焦后不错投、不抢焦点、销毁/重建/移窗即失效停投）；以虚拟键码 + 扩展位区分 `enter`/`return` 与 `kp_enter`；鼠标左/中/右键独立持有与逆序异常/取消/断连清理；以窗口消息实际入队结果为准，消除零入队或部分入队误报 `dispatched: true`；合入官方临时顶层 UWP `CoreWindow` 过滤与高 DPI 截图修正。

## 基准对照数据与优化来源

第 1–3 节数据对照 **DeepSeek Harness 原版 `0.3.0-rc.2`** 实测获得，第 4 节对照 **原版 `0.3.0-rc.4`** 实测获得（完整用例、靶子与原始基线在 `bench/` 目录，详细记录见 `bench/docs/findings.md`）。

### 1. 日常多窗口宿主机（只读直测真实 `dsh-cua-windows.exe`）

测试环境：Win11 专业版 26300，Ryzen 9 9950X，2560×1440，测时 662 个进程 / 17,378 个线程 / 20 个可见顶层窗口，零弹窗只读读取已有 8 行窗口（p50）：

| 指标 | 优化前（`5a8379f`，已除 `SessionId` 热点） | `v0.1.0+` | 变化幅度 | 幅度来源 |
| --- | --- | --- | --- | --- |
| `DesktopWindows.Observe`（20 窗口扫描） | 370.0 ms | **1.87 ms** | **-99.5%（198×）** | 去掉 `net48` 下 20 次 `Process.ProcessName` 全机进程快照（364.1 → 0.39 ms），并将 20 次跨 STA 线程 AUMID 查询合并为 1 次（4.28 → 0.21 ms） |
| `listApps`（枚举 14 个运行中应用，集合一致） | 331.2 ms | **2.19 ms** | **-99.3%（151×）** | 同上，直接复用已有进程句柄调 `QueryFullProcessImageNameW` |
| `listWindows` | 292.2 ms | **3.00 ms** | **-99.0%（97×）** | 同上 |
| `getState`（8 行小窗口读树） | 330.1 ms | **9.71 ms** | **-97.1%（34×）** | `getState` 每次会先跑全桌面 `Windows.Refresh`，省去约 330 ms 固定开销（纯 UIA 读树本身只需几毫秒） |
| `getState(showDiff: true)` | 320.8 ms | **10.08 ms** | **-96.9%（32×）** | 同上，消除了原版 `showDiff` 无变化时仍白等约 350 ms 的固定开销 |
| 单次 `DesktopSession.Locked()`（对照原版 `0.3.0-rc.2`） | ~17.6 ms | **~0.5–1.3 ms** | **约 -93%** | `5a8379f` 去掉每次调用 `Process.GetCurrentProcess().SessionId` 的 1.83 MB 全机快照（~15.5 ms），连带让宿主机 `setValue`/`invoke` 单次少 ~15 ms、`screenshot` 少 ~35 ms |

> 说明：在 `.NET Framework 4.8`（`net48`）运行时下，`Process.ProcessName` 与 `Process.SessionId` 内部都会调用 `NtQuerySystemInformation(SystemProcessInformation)` 抓全机进程与线程表快照。宿主机平时进程多、常开窗口多，放大为 `O(可见顶层窗口数 × 全机进程线程数)`；换成复用句柄的 `QueryFullProcessImageNameW`（单次 0.08 ms）和 `WTS_CURRENT_SESSION` 后，这部分固定开销基本归零。

### 2. 隔离测试机（干净 Win11 VM，全量 8 用例 × 3 轮成对 ABBA 对照）

测试环境：VMware Win11 企业评估版 26300，8 核 16 GB，2560×1440 / 150% 缩放，仅运行测试本身。下表为同批次原版 `native` vs `v0.2.0`（`6e668bf`）各跑 3 轮全量 8 用例（共 69 项测试）的成对中位数对照（`v0.2.0` **69/69 全过**，单轮 `182–183 s`；原版 `67/69`，单轮 `203–255 s`，2 轮在 `typeText` 失败）：

| 维度 / 用例 | 原版 `0.3.0-rc.2` | `v0.2.0`（`6e668bf`） | 变化幅度 | 幅度来源 |
| --- | --- | --- | --- | --- |
| **Win11 默认锁屏检测**（`LockApp`） | 误报 `sessionLocked: false`，UIA 动作耗时 **2024–4045 ms** 并改写靶子 | 准确 `sessionLocked: true`，**14–23 ms** 拦为 `SESSION_LOCKED`、零误改 | **从漏判到 100% 拦截** | `WTSQuerySessionInformationW(WTSSessionInfoEx)` 直接读系统会话锁屏标志 |
| **长列表整树读取**（`02-list-100 / 1000 / 3000`） | 314 / 2460 / 7175 ms | **52.9 / 195 / 513 ms** | **5.9× / 12.6× / 14.0×** | `TreeScope.Element \| TreeScope.Subtree` 一次性预取替代逐节点 `TreeWalker` 跨进程 COM RPC（整次调用同步提速 **4.0× / 11.7× / 9.4×**） |
| **动态按钮 `showDiff` 轮询**（`03-dynamic-500 / 3000`） | 读树 75 / 71 ms；反应 139 / 135 ms | **读树 10 / 9 ms；反应 56.6 / 54.4 ms** | **读树 7.5×–7.9×；反应 -59% ~ -60%** | `DiffFastPath` 空通知 O(1) 快路径跳过无效整树遍历，显著缩短轮询间隔 |
| **大列表空 `showDiff` 专项**（`100 / 1000 / 3000` 行） | 314 / 2460 / 7175 ms（原版每次仍整树遍历） | **11 / 10 / 9 ms**（20/20 空读，3s 紧循环 CPU 占单核 22.8%） | **O(1) 压平（3000 行约 800×）** | 六门禁 + 滚动保护命中后只读复用 `previous.Elements` 并签发新 `snapshotId`，跨快路径 `invoke` 与 `ChildRemoved` 语义全保留 |
| **动态按钮整树轮询**（`03-dynamic-500 / 3000-full`） | 读树 70 / 72 ms；反应 81.4 / 72.8 ms | **读树 40 / 39 ms；反应 52.6 / 46.4 ms** | **读树 1.8×；反应 -35% ~ -36%** | P0-1 子树预取连带加速小页面整树读取 |
| **四框架能力矩阵读树**（`04-matrix` Chromium / WPF / WinForms / DPI） | 80 / 101 / 111 / 106 ms（生效 `9/7/9/9`） | **44 / 80 / 96 / 98 ms**（生效 `9/7/9/9`） | **-45% / -21% / -14% / -8%** | 子树预取全框架收益，能力边界与原版 100% 一致 |
| **50 字段批量 `setValue`**（`01-form-50-setValue`） | 1167 ms（50/50） | **980 ms**（50/50） | **-16%** | 首读大表单控件树提速叠加快照热点消除 |
| **50 字段滚动表单 `typeText`**（`01-form-50-typeText`） | 2113 ms，但 **3 轮败 2 轮**（中位正确数 45/50，第 3 轮卡至 52.8s） | **3971 ms，3/3 全过 50/50** | **失败率降至 0%（刻意耗时权衡）** | `ScrollIntoView` 与滚动后窗口内点击等待 `BoundingRectangle` 入窗并两帧稳定（≤1 px）；未滚动普通点击零额外开销 |
| **并发键鼠下后台打字**（`05-user-active` 800 ms） | 28 ms（5/5） | **16 ms**（5/5） | **-43%** | `WithWindowInputThread` 焦点已在目标控件内时跳过冗余 `SetFocus` |
| **双连接并行**（`07-parallel` shared / separate） | 572/585、577/999 ms | **470/540、489/951 ms** | **-5% ~ -18%** | 读树与窗口枚举固定开销下降 |
| **截图 / 坐标拖拽**（`06-screenshot` / `08-drag`） | 111/108/125 ms；651 ms（偏差 7 px） | **104/111/120 ms；640 ms（偏差 7 px）** | **基本持平** | 尚未动及（截图复用 D3D11 与多窗口并发排在后续 P1） |

> 已知权衡：v0.2.0 在托管 `System.Windows.Automation` `Subtree` 预取下的原生堆持续积累问题已在 v0.2.1 中通过全链路切换至原始指针派发原生 COM UIA 与确定性 `IUnknown::Release` 归还解决。

### 3. v0.2.1 窄预算读树与纯原生 COM 内存治理实测（`4971c7c`，43 份封存回执）

测试环境：VMware Win11 企业评估版 26300，8 核 16 GB，`Edge 159.0.4402.72`，`UIA 7.2.26100.9949`，`CLR 4.8.9345.0`，`DSH 0.3.0-rc.2`；`Protocol.Tests.csproj` Release 通过 **`2474`** 项检查：

| 维度 / 场景 | 对照基线 | `v0.2.1`（`4971c7c`） | 说明 |
| --- | --- | --- | --- |
| **`edge3000` 窄读 `N33` / `D3`** | v0.2.0 约 `502 / 482 ms` | **`111.5 / 22.7 ms`**（`N33/N32=0.994`，`D3/D2=1.090`） | 提速约 **4.5× / 21×**，严守不预取全子树规则 |
| **整树 / 默认 / 万行截断 / 空 `showDiff`** | — | `full p50=551.0 ms`（`g4-speed` `540.4 ms`）、`default p50=474.2 ms`、`truncated (10k) p50=1588.2 ms`、`diff p50=10.2 ms` | 100/100 空帧，`item-2991` 独立确认 1 次 |
| **三窗窄读长稳**（300 次无插桩 / 3 分钟探针） | v0.2.0 三窗 150 次 `N33` 私有内存 `+312.6 MiB` | `n33-300`: `+0.89 / +1.21 / +0.32 MiB`；`d3-300`: `+0.71 / +0.76 / +0.05 MiB`；`d3-3m`（3180 读）斜率 `-2.56e-8 MiB/读`；`n33-3m`（1206 读）默认堆 `-0.111 MiB` | 探针 `n33-3m` `privateMiB +0.59 MiB` 来自探针日志 `CLR committed +0.62 MiB`，非原生泄漏 |
| **60s 连续 `D3` 默认堆漂移**（`drift-diag`） | 旧式 Walker `+52.233 KiB/s`（`80B +4064`） | 纯 COM **`+0.552 KiB/s`**（`80B 0`） | 降幅 **98.9%** |
| **宽读深度堆普查与 300 次整读**（`g7-census` / `g7-soak`） | 旧版整读后半段约 `+0.875 MiB/读` | `maxBlock=0.0006 MiB`、`maxCrossover=0.0110 MiB`、`max80B=0`、`acquired/released=600910/600907`；探针 300 次整读三段斜率全负（`-0.000631 / -0.000184 / -0.000408 MiB/读`） | 无插桩 300 次整读静置后回落至 `119.4 MiB`（较起点 `-3.24 MiB`） |
| **四框架等价与生命周期**（`parity` / `diff-multi`） | 旧链基线 `p0diag-c1e8661c-e22e` | Chromium / WinForms / WPF 零语义差异（`comReads=15 / legacyReads=0 / fallbacks=0`）；三窗关闭后 `liveElements=0 / liveSnapshots=0 / acquired=released=36499` | `survivedDeltaMiB=0.18 MiB`（≤5 MiB） |

### 4. v0.2.2 同步 DSH `0.3.0-rc.4` 与精简实机验收（`9c25d104`）

测试环境：VMware Win11 企业评估版 `10.0.26300`（单屏 2560×1440 / 150%），隔离 `DSH 0.3.0-rc.4` 宿主（`Electron 44.11.5`）；`Protocol.Tests` Release 通过 **`2579`** 项检查：

| 指标 / 维度 | 官方内置 `0.3.0-rc.4`（`A`） | `v0.2.2`（`B` = `9c25d104`） | 加速比 / 结果 |
| --- | --- | --- | --- |
| **常规功能矩阵（`01`–`08` 不含 `05`）** | 19/20（`01-form-50-typeText` **44/50** 漏填/串字段） | **20/20**（零能力丢失） | `B` 保留 `ScrollSettling`（`click` p50 `43.7` vs `8.2 ms`），消除滚动动画竞态 |
| **纯空 `showDiff`**（3000 行，34 帧） | 7292.3 ms | **8.7 ms** | **838.2×** |
| **长列表整读**（100 / 1000 / 3000 行） | 324.9 / 2410.0 / 7341.3 ms | **56.8 / 210.7 / 537.5 ms** | **5.7× / 11.4× / 13.7×**（`probe.first3000` **12.1×**） |
| **窗口发现**（`listApps` / `getState`，30 次热样本） | 7.7 / 7.4 ms | **1.9 / 1.9 ms** | **4.1× / 3.9×** |
| **动态按钮 / 四框架 / 截图 / 并行 / 拖拽** | `03-500-diff` 129 ms；`chromium` 80 ms | **72.7 ms；46 ms** | **1.77× / 1.74×**；`06`/`07`/`08` **1.02×–1.16×** |
| **50 字段 `setValue` / `typeText`** | 1268.1 ms (50/50)；2252.5 ms (**44/50**) | **1402.9 ms (50/50)；4144.8 ms (50/50)** | `0.90×` / `0.54×`（`B` 完整正确） |
| **6 项键鼠永久回归** | — | `pairs` 17/17、`recipient` 9/9、`buttons` 6/6、`mixed` 10/10、`normal` 9/9、`dispatch-probe` 35/35 | **6/6 全通过**（`dispatch-probe` 使用隔离插桩构建） |
| **`v0.2.1` COM / 有界树 / G6 复核** | — | `N33` 127.1 ms、`D3` 29.0 ms、`default` 530.8 ms、`full` 609.4 ms（3000 项）、`showDiff` 11.3 ms（5/5 空）；30 次连读 `deltaWsMB=+0.25 MB`、`deltaHandles=+3`、`deltaPrivMB=+39.4 MB` | G6 `main`/`fresh`/`geometry` 全 `pass`（`postActionFreshRead=true`） |

> 验收边界与豁免说明（详见 `bench/docs/findings.md` 第四轮记录）：
> - `09` UWP：原生过滤 4/4、真机 UWP 登记/激活/授权/`forms` 读取/零残留清理均已验证；Win11 `10.0.26300` 上次级 `CoreWindow` 在 `request-host` 前始终处于 `DWM_CLOAKED_SHELL (cloaked=2)` 且无 `visible` 事件，挂接前未遮罩瞬态捕捉标记为系统边界（证据不足）。
> - `10` 高 DPI：3 尺寸×5 图（24 PNG）、3 次拖拽最大偏差 7 px、真实变尺拒拍（`during=4`）与恢复 `[1080,501]` 全通过；单屏 150% Win11 `26300` 11 形态均等尺寸，仅豁免稳态尺寸不一致子项。
> - 精简验收范围：未启用系统输入运行 `05-user-active-100/300/800`，也未执行对 `v0.2.0` 的三轮 ABBA（不宣称 `69/69`）。

## 工作方式

- `cordis.patch.yml` 停用自带的 `cua-windows` 行，把本插件插入同一个 `cua-runtime` 组，继续受“自动电脑操作”开关控制。同一时间只能有一个桌面后端。
- 核心包 `@deepseek-ai/dsh-cua`（对象接口、授权、工具）仍用 DSH 自带的，界面插件仍由宿主提供。
- 本插件 = 上游 Windows 后端的 TypeScript（打包成 `lib/windows.js`）+ 本地构建的 C# 辅助程序（`native/bin/win-x64/`）。
- DSH `0.4.0-rc.1` 的窗口预览程序在内置 Windows 包中。Plus 优先使用随包的预览程序，否则查找宿主 CUA 核心包同目录下的内置 Windows 包；不从自定义 `helperPath` 旁加载。找不到时不注册预览路径，普通操作仍可用。

## 目录

```text
upstream/computer-use/   上游 deepseek-harness 的 packages/computer-use，原样导入（upstream 分支）
scripts/build.mjs        构建：TS 打包 + dotnet publish 辅助程序
fast-control/            快速表单、字段顺序、写入保护和可选的辅助判断
dev/cua-mcp.patch.yml    测试用：让 dsh --profile cua-mcp 改用本插件
cordis.patch.yml         插件补丁（桌面版 / web 配置）
locale/、icon.svg        插件页显示的名称、说明和图标
bench/                   测试：用例、测试工具和基线数据（原 dsh-cua 仓库，连同历史并入），见 bench/README.md
```

## 构建

从源码构建需要 Node.js 22.12+ 和 .NET SDK 10（`dotnet` 在 PATH 里，或装在 `%LOCALAPPDATA%\Microsoft\dotnet`）。

```powershell
npm ci --legacy-peer-deps
npm run build
```

## 安装

1. 按页首的兼容表下载对应版本的 `.tgz` 和 `.tgz.sha256`，不要选择 GitHub 自动生成的 Source code 压缩包。辅助程序由本项目构建，未经 DeepSeek 数字签名。
2. 在下载目录核对 SHA-256。以下命令以预发布版为例；若使用稳定版，把文件名中的 `0.3.1-rc.1` 换成 `0.3.0`。摘要不一致时请勿安装。

   ```powershell
   Get-FileHash .\dsh-cua-plus-0.3.1-rc.1.tgz -Algorithm SHA256
   ```

3. 在 DSH 的 **插件 > 添加插件** 中选中核验过的 `.tgz`。也可通过 CLI 安装，将 `<你的profile>` 替换为目标配置名：

   ```powershell
   dsh plugin --profile <你的profile> add .\dsh-cua-plus-0.3.1-rc.1.tgz
   ```

4. 按宿主提示完成安装，在 **插件 > 内置插件配置** 中开启「自动电脑操作」。如需回退，停用或移除本插件即可恢复内置 Windows 后端；不要在不兼容的宿主上强制加载旧版。
5. 在插件列表核对版本和加载状态。若宿主提示不兼容或需要重启，请按提示处理。仅开启「自动电脑操作」不能证明 Plus 已加载。

**本地开发：** 完成[构建](#构建)后，选择源码目录即可链接安装；若需可分发的本地安装包，运行 `npm pack`。

## 上游同步

`upstream` 分支只放上游原样导入的代码。上游出新版时：切到 `upstream`，替换 `upstream/computer-use/` 并提交，再合并到 `main`。合并时保留 `main` 侧增量，尤其是 Windows 入口、表单桥接和 `native-build.ts` 的新旧辅助程序接口适配；不要在 `main` 整体覆盖该目录。

## 版本与兼容

`engines.dsh` 限定支持的 DSH 版本（v0.3.1-rc.1 为 `>=0.3.0-rc.4 <0.3.1 || 0.4.0-rc.1`），版本不符时 DSH 会拒绝加载，自带后端照常工作。

在 DSH `0.4.0-rc.1` 中，`mouseMove` 支持 `moveBy: true`：窗口消息从客户区中心计算物理像素偏移，系统输入则按相对量投递。千分比坐标请用 `normalized: true`，不能与 `moveBy` 同用。测试用的 `simulateUserInput` 默认关闭。系统输入请求和批准仍遵循宿主设置。旧版宿主沿用自己的公共接口，不会因更新插件获得新版 API。

## 许可

本项目增量代码采用 [MITNC-1.0（MIT + No Claude）](LICENSE) 许可证（见 `LICENSE`）：除 Anthropic, PBC 及其关联方等排除对象外，授予与 MIT 相同的权利；排除对象不获得任何授权。该许可证属于源码可用（source-available），并非 OSI 认可的开源许可证。

`upstream/computer-use/` 下来自 DeepSeek Harness 原版的代码版权归 DeepSeek，继续适用 MIT 许可证，详见 `upstream/LICENSE`；这些上游代码不属于本次许可变更的范围。其他第三方组件同样保留各自原有许可证。
