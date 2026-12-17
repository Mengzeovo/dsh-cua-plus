# dsh-cua

用一组有代表性的用例刻画 DSH 自动电脑操作（Computer Use）原版的能力极限，再逐步选指标、做优化、复测对比。

## 约定

- 原版：本机安装的 DeepSeek Harness Desktop 0.3.0-rc.2，不做任何改动。
- 第一层（当前）：对象接口层。测试程序通过 MCP 连接 `dsh --profile cua-mcp`，用 `cua_run_code` 执行固定脚本，全程不调模型。
- 第二层（之后）：整任务层，带模型跑完整任务。等第一层有完整实现并且做过优化后再引入；模型用 `mycpa2/kimi-k3.1-pro`，每个用例跑 3 次。
- 判断对错只看测试靶子自己记录的状态，不看 DSH 内部。
- 会模拟键鼠输入、占用电脑的用例，运行前先告知。
- `cua-mcp` 使用本目录下独立的 `.dsh-home`，不碰 `~/.dsh`。应用授权由测试客户端按白名单应答，只放行测试靶子。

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

原生靶子 `fixtures/win/Fixture.cs` 用 .NET Framework 自带的 `csc.exe` 自动编译到 `tmp/bin/`，不需要另装 .NET SDK。