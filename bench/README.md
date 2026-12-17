# dsh-cua（bench）

用一组有代表性的用例刻画 DSH 自动电脑操作（Computer Use）原版的能力极限，再逐步选指标、做优化、复测对比。

本目录原是独立仓库 `dsh-cua`，2026-12-17 连同提交历史并入 dsh-cua-plus 的 `bench/`，用来测原版和本插件的替换后端。

## 约定

- 原版：本机安装的 DeepSeek Harness Desktop 0.3.0-rc.2，不做任何改动。
- 第一层（当前）：对象接口层。测试程序通过 MCP 连接 `dsh --profile cua-mcp`，用 `cua_run_code` 执行固定脚本，全程不调模型。
- 第二层（之后）：整任务层，带模型跑完整任务。等第一层有完整实现并且做过优化后再引入；模型用 `mycpa2/kimi-k3.1-pro`，每个用例跑 3 次。
- 判断对错只看测试靶子自己记录的状态，不看 DSH 内部。
- 会模拟键鼠输入、占用电脑的用例，运行前先告知。
- `cua-mcp` 使用独立的 Harness home（默认 `%LOCALAPPDATA%\dsh-cua\home`），不碰 `~/.dsh`。应用授权由测试客户端按白名单应答，只放行测试靶子。

## 目录

```text
fixtures/   测试靶子：网页、PowerShell 起的 WinForms/WPF 窗口等，自己记录收到的输入
harness/    MCP 客户端、浏览器启动等测试工具
cases/      用例，一个文件一个，用 node --test 运行
results/    baseline/ 存原版的固定结果；runs/ 是每次运行的原始输出（不入库）
docs/       方法、指标定义、结论（findings.md 是目前的基线和发现）
```

`harness/` 里的 `explore.mjs`、`probe-*.mjs` 是排查用的小工具，不属于用例。

## 运行

前提：桌面解锁，运行期间不要操作键盘鼠标（打字类操作会等你停手）。测试会临时打开 Edge 应用窗口，结束后自动关闭。

```powershell
npm test            # 跑全部用例；桌面锁定时界面用例自动跳过
npm run baseline    # 把每个用例最近一次解锁状态下的结果复制到 results/baseline/
```

环境变量：

- `DSH_CUA_ALLOW_LOCKED=1`：锁屏时也强制运行（只用于调试，结果会标记 `desktop.locked: true`，不当基线）。
- `DSH_CUA_ALLOW_INPUT=1`：运行用例 5（约 27 秒），它会模拟系统鼠标输入（鼠标 1 像素抖动，合计约 12 秒），运行前先告知用户。
- `DSH_CUA_HOME`：cua-mcp 用的 Harness home，默认 `%LOCALAPPDATA%\dsh-cua\home`。
- `DSH_CUA_BROWSER`：`edge`（默认）或 `chrome`。
- `DSH_INSTALL_ROOT`：DeepSeek Harness 的安装目录，默认 `E:\DeepseekHarness`。
- `DSH_CUA_PATCH`：额外的补丁层，用来换成被测的 Windows 后端，例如 `../dev/cua-mcp.patch.yml`；补丁所在仓库会先被装进 cua-mcp 配置。
- `DSH_CUA_VARIANT`：写进结果的变体名，原版是 `native`，替换后端如 `plus-0.1.0`。
- `DSH_CUA_ENV`：写进结果的环境名，宿主机 `host`（默认），虚拟机 `vm`；对比和基线都只在同一环境内进行。

原生靶子 `fixtures/win/Fixture.cs` 用 .NET Framework 自带的 `csc.exe` 自动编译到 `tmp/bin/`，不需要另装 .NET SDK。

## 对比替换后端

```powershell
node harness/ab.mjs --rounds 3 --variant plus-0.1.0 cases/02-long-list.test.mjs   # 按 ABBA 交替跑原版和替换后端
node harness/compare.mjs native plus-0.1.0 --env vm                                 # 每个指标取中位数对比
```

## 在虚拟机里跑

界面用例会打开窗口、抢前台，所以平时在 VMware 测试机里跑，不打扰宿主机。测试机和工具在 `E:\VMMachine\dsh-cua-win11`：
Windows 11 企业评估版 26300，2560×1440、150% 缩放；`vm.ps1` 在测试机里执行脚本并取回输出，`tools/vnc-shot.mjs` 截取测试机画面。
测试机里 DSH 在 `C:\DeepseekHarness`，本仓库在 `C:\work\dsh-cua-plus`，并设置了 `DSH_INSTALL_ROOT` 和 `DSH_CUA_ENV=vm`。
