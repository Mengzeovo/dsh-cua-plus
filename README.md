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
   - 原版在 Chromium/Edge 触发异步平滑滚动后立即点击元素，容易读到滚动前或滚动中途的过时坐标，导致越界报错、失焦空填或跨字段串字；为 `ScrollIntoView` 与滚动后窗口期内的元素点击补充坐标稳态等待（无滚动普通点击保持零额外开销），并在后台打字路径保护已有子控件焦点、校验 `PostMessage` 返回值。隔离测试机 50 字段表单 `typeText` 从 43% 失败率恢复至 11/11 全通过。

## 基准对照数据与优化来源

所有数据均对照 **DeepSeek Harness 原版 `0.3.0-rc.2`** 实测获得（完整用例、靶子与原始基线在 `bench/` 目录，详细记录见 `bench/docs/findings.md`）。

### 1. 日常多窗口宿主机（只读直测真实 `dsh-cua-windows.exe`）

测试环境：Win11 专业版 26300，Ryzen 9 9950X，2560×1440，测时 662 个进程 / 17,378 个线程 / 20 个可见顶层窗口，零弹窗只读读取已有 8 行窗口（p50）：

| 指标 | 优化前（`5a8379f`，已除 `SessionId` 热点） | `v0.1.0` | 变化幅度 | 幅度来源 |
| --- | --- | --- | --- | --- |
| `DesktopWindows.Observe`（20 窗口扫描） | 370.0 ms | **1.87 ms** | **-99.5%（198×）** | 去掉 `net48` 下 20 次 `Process.ProcessName` 全机进程快照（364.1 → 0.39 ms），并将 20 次跨 STA 线程 AUMID 查询合并为 1 次（4.28 → 0.21 ms） |
| `listApps`（枚举 14 个运行中应用，集合一致） | 331.2 ms | **2.19 ms** | **-99.3%（151×）** | 同上，直接复用已有进程句柄调 `QueryFullProcessImageNameW` |
| `listWindows` | 292.2 ms | **3.00 ms** | **-99.0%（97×）** | 同上 |
| `getState`（8 行小窗口读树） | 330.1 ms | **9.71 ms** | **-97.1%（34×）** | `getState` 每次会先跑全桌面 `Windows.Refresh`，省去约 330 ms 固定开销（纯 UIA 读树本身只需几毫秒） |
| `getState(showDiff: true)` | 320.8 ms | **10.08 ms** | **-96.9%（32×）** | 同上，消除了原版 `showDiff` 无变化时仍白等约 350 ms 的固定开销 |
| 单次 `DesktopSession.Locked()`（对照原版 `0.3.0-rc.2`） | ~17.6 ms | **~0.5–1.3 ms** | **约 -93%** | `5a8379f` 去掉每次调用 `Process.GetCurrentProcess().SessionId` 的 1.83 MB 全机快照（~15.5 ms），连带让宿主机 `setValue`/`invoke` 单次少 ~15 ms、`screenshot` 少 ~35 ms |

> 说明：在 `.NET Framework 4.8`（`net48`）运行时下，`Process.ProcessName` 与 `Process.SessionId` 内部都会调用 `NtQuerySystemInformation(SystemProcessInformation)` 抓全机进程与线程表快照。宿主机平时进程多、常开窗口多，放大为 `O(可见顶层窗口数 × 全机进程线程数)`；换成复用句柄的 `QueryFullProcessImageNameW`（单次 0.08 ms）和 `WTS_CURRENT_SESSION` 后，这部分固定开销基本归零。

### 2. 隔离测试机（干净 Win11 VM，全量 8 用例对照原版基线）

测试环境：VMware Win11 企业评估版 26300，8 核 16 GB，2560×1440 / 150% 缩放，仅运行测试本身。干净虚拟机窗口和进程很少，原本就没有宿主机上的多窗口快照放大效应，因此这里的差异主要来自**锁屏安全、滚动稳定性和后台输入路径**：

| 维度 / 用例 | 原版 `0.3.0-rc.2` | `v0.1.0` | 变化幅度 | 幅度来源 |
| --- | --- | --- | --- | --- |
| **Win11 默认锁屏检测**（`LockApp`） | 误报 `sessionLocked: false`，UIA 动作耗时 **2024–4045 ms** 并改写靶子 | 准确 `sessionLocked: true`，**14–23 ms** 拦为 `SESSION_LOCKED`、零误改 | **从漏判到 100% 拦截** | 改用 `WTSQuerySessionInformationW(WTSSessionInfoEx)` 直接读系统会话锁屏标志，不再仅依赖 `OpenInputDesktop` 桌面名 |
| **50 字段滚动表单 `typeText` 成功率** | 6/14 失败（**43% 失败率**：越界报错/空填/串字） | **11/11 全过**（550/550 字段 0 错） | **失败率 43% → 0%** | `ScrollIntoView` 与滚动后 500 ms 窗口内的 `click(elementId)` 等待 `BoundingRectangle` 入窗并连续两帧稳定（≤1 px） |
| ├ 其中单字段纯 `typeText` p50 | ~14.0 ms | **8.9 ms** | **-36%** | `WithWindowInputThread` 先查 `GetGUIThreadInfo`，焦点已在目标窗口或子控件内时跳过冗余 `SetFocus` |
| ├ 其中 `01-form-50-typeText` 总耗时 | 2261 ms（但 43% 失败） | **3790 ms**（稳过） | **+68%（刻意权衡）** | 滚动后点击多做 1 帧（~25 ms）稳态确认换取零失误；未滚动控件走快路径不增加等待 |
| **WinForms / WinForms-DPI 后台打字**（`04-matrix`） | 26 / 25 ms | **18 / 15 ms** | **-31% / -40%** | 省去冗余 `SetFocus` 切换开销 |
| **并发键鼠下后台打字**（`05-user-active` 800 ms） | 29 ms | **21 ms** | **-28%** | 同上 |
| **小窗口读树**（`03-dynamic` 4 组 p50） | 73 / 79 / 73 / 71 ms | **72 / 73 / 67 / 69 ms** | **-1% ~ -8%** | 干净 VM 窗口少，仅消除少量进程快照与 STA 调度开销 |
| **双连接并行**（`07-parallel`） | 612/603、587/1043 ms | **574/595、560/1014 ms** | **-1% ~ -6%** | 同上 |
| **未滚动普通点击 / 大树（1000–3000 行）/ `setValue` / 截图 / 拖拽** | 7 ms / 2.47–7.52 s / 1.15 s / 100–123 ms / ~650 ms | 7–8 ms / 2.55–7.43 s / 1.15 s / 110–123 ms / ~660 ms | **基本持平** | 未滚动点击不进入稳态等待；大树 UIA 遍历与截图本轮未做专项改动 |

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
  dsh plugin --profile <你的profile> add https://github.com/Mengzeovo/dsh-cua-plus/releases/download/v0.1.0/dsh-cua-plus-0.1.0.tgz
  ```

- **从本地源码目录安装**：
  先执行 `npm install && npm run build`，再在 DSH 的 **插件 > 添加插件** 里选择本目录（本地目录安装会链接到这里，重新构建后重新加载即可生效）。

## 上游同步

`upstream` 分支只放上游原样导入的代码。上游出新版时：切到 `upstream`，替换 `upstream/computer-use/` 并提交，再合并到 `main`。

## 版本与兼容

`engines.dsh` 限定支持的 DSH 版本（目前 `>=0.3.0-rc.2 <0.3.1`），版本不符时 DSH 会拒绝加载，自带后端照常工作。

## 许可

本项目增量代码采用 MIT 协议（见 `LICENSE`）。`upstream/computer-use/` 下来自 DeepSeek Harness 原版的代码版权归 DeepSeek（MIT），详见 `upstream/LICENSE`。
