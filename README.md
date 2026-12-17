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
