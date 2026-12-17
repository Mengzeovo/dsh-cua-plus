# dsh-cua-plus

DeepSeek Harness（DSH）自动电脑操作的 Windows 后端分支。目标：像普通插件一样安装，就能替换 DSH 自带的 Windows 后端；卸载后自动恢复。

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

在 DSH 的 **插件 > 添加插件** 里选择本目录（本地目录安装会链接到这里，重新构建后重新加载即可生效）。

## 上游同步

`upstream` 分支只放上游原样导入的代码。上游出新版时：切到 `upstream`，替换 `upstream/computer-use/` 并提交，再合并到 `main`。

## 版本与兼容

`engines.dsh` 限定支持的 DSH 版本（目前 `>=0.3.0-rc.2 <0.3.1`），版本不符时 DSH 会拒绝加载，自带后端照常工作。

## 许可

MIT。上游代码版权归 DeepSeek，见 `upstream/LICENSE`。
