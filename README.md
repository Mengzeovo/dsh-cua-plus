# dsh-cua-plus

基于 **DeepSeek Harness（DSH）原版**（`deepseek-harness` 标签 `dsh-v0.3.0-rc.2`，提交 `3c8592f541`）的 `packages/computer-use` 做的 Windows 自动电脑操作后端优化插件。

本项目并非独立重写的新框架：核心接口、授权机制、通信协议与界面体验全部沿用 DSH 原版，仅在原版 Windows 后端代码之上做可对照验证的增量修复与性能优化。目标是像普通插件一样安装即可替换自带 Windows 后端，卸载后自动恢复原版。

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

## 基准对照数据与优化来源

所有数据均对照 **DeepSeek Harness 原版 `0.3.0-rc.2`** 实测获得（完整用例、靶子与原始基线在 `bench/` 目录，详细记录见 `bench/docs/findings.md`）。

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

> 已知权衡：大树读取（`maxElements > 32 && maxDepth >= 3`）下，单窗快照会连带保活该窗最近一次 `Subtree` 预取子树直至下次 `getState` 覆盖或断开释放（每窗至多 1 份，有界无泄漏）。

## 工作方式

- `cordis.patch.yml` 停用自带的 `cua-windows` 行，把本插件插入同一个 `cua-runtime` 组，继续受“自动电脑操作”开关控制。同一时间只能有一个桌面后端。
- 核心包 `@deepseek-ai/dsh-cua`（对象接口、授权、工具）仍用 DSH 自带的，界面插件（动画、实时预览、会话面板）不受影响。
- 本插件 = 上游 Windows 后端的 TypeScript（打包成 `lib/windows.js`）+ 本地构建的 C# 辅助程序（`native/bin/win-x64/`）。

## 目录

```text
upstream/computer-use/   上游 deepseek-harness 的 packages/computer-use，原样导入（upstream 分支）
scripts/build.mjs        构建：TS 打包 + dotnet publish 辅助程序
dev/cua-mcp.patch.yml    测试用：让 dsh --profile cua-mcp 改用本插件
cordis.patch.yml         插件补丁（桌面版 / web 配置）
locale/、icon.svg        插件页显示的名称、说明和图标
bench/                   测试：用例、测试工具和基线数据（原 dsh-cua 仓库，连同历史并入），见 bench/README.md
```

## 构建

需要 Node.js 22+ 和 .NET SDK 10（`dotnet` 在 PATH 里，或装在 `%LOCALAPPDATA%\Microsoft\dotnet`）。

```powershell
npm install
npm run build
```

## 安装

- **从 GitHub Release 预构建包安装（推荐，无需本机安装 .NET SDK）**：
  在 DSH 的 **插件 > 添加插件** 中使用 Release 中的 `.tgz` 链接，或命令行执行：

  ```powershell
  dsh plugin --profile <你的profile> add https://github.com/Mengzeovo/dsh-cua-plus/releases/download/v0.2.0/dsh-cua-plus-0.2.0.tgz
  ```

- **从本地源码目录安装**：
  先执行 `npm install && npm run build`，再在 DSH 的 **插件 > 添加插件** 里选择本目录（本地目录安装会链接到这里，重新构建后重新加载即可生效）。

## 上游同步

`upstream` 分支只放上游原样导入的代码。上游出新版时：切到 `upstream`，替换 `upstream/computer-use/` 并提交，再合并到 `main`。

## 版本与兼容

`engines.dsh` 限定支持的 DSH 版本（目前 `>=0.3.0-rc.2 <0.3.1`），版本不符时 DSH 会拒绝加载，自带后端照常工作。

## 许可

本项目增量代码采用 MIT 协议（见 `LICENSE`）。`upstream/computer-use/` 下来自 DeepSeek Harness 原版的代码版权归 DeepSeek（MIT），详见 `upstream/LICENSE`。
