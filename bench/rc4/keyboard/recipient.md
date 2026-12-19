# K4：原接收者与会话归属

本目录的单元检查只测试回执判据和独立授权契约。它们不启动窗体，不算真实窗口结果。K1 与双回车仍用[原来的入口](README.md)，不能因为 K4 结果而跳过。

## 本地检查

从独立工作树根目录，先运行：

```powershell
node --test bench/rc4/keyboard/guard.test.mjs bench/rc4/keyboard/recipient.test.mjs
node --check bench/rc4/keyboard/recipient.mjs
```

授权试验需要已装的 rc.4 桌面版及其内置 Node 24。仅在独立 Node 进程运行内存测试；不启动 DSH、不接触任何配置或真实许可、不连接辅助程序。仅转译安装目录中导出的同版源，逐个与检出比较（忽略 CRLF 差异）。缺依赖或版本不符即停。

```powershell
$start = [System.Diagnostics.ProcessStartInfo]::new($env:DSH_NODE_EXECUTABLE)
$start.Environment['ELECTRON_RUN_AS_NODE'] = '1'
$start.UseShellExecute = $false
$start.RedirectStandardOutput = $true
$start.RedirectStandardError = $true
$start.ArgumentList.Add((Resolve-Path -LiteralPath 'bench/rc4/keyboard/access-contract.cjs').Path)
$proc = [System.Diagnostics.Process]::Start($start)
$err = $proc.StandardError.ReadToEndAsync()
$out = $proc.StandardOutput.ReadToEnd()
$proc.WaitForExit()
[Console]::Out.Write($out)
[Console]::Error.Write($err.Result)
if ($proc.ExitCode) { throw 'Access contract failed' }
```

这是 `ApplicationAccess.select/run/revoke` 的契约测试。参照官方 `cua/tests/permission-fixture.ts`，真实 `CuaPermissionStore` 以无配置内存方式工作，只有测试子类声明可记住决定，测试回答和客户端均为虚构。忘记已保存的授权、另一会话一次拒绝均不撤销当前会话。对照 `cua/tests/application-access.spec.ts` 的跨会话失效场景，操作准备期间旧权限失效后，本次和后续调用均应收到 `APP_ACCESS_REVOKED`，派发回调均不应执行。它不证明真实宿主撤权。

## 专用来宾场景

仅在已告知、明确授权本次临时旁置并持有独占权时，遵循[公共入口约束](../host/README.md)逐次执行。每轮都必须先读完上一次原始回执、核对图片和清理，无残留后才能继续。分支限已审核的干净 `rc4/t04`，必须包含最新本地集成分支，不能传入任意修订。原 `plus-keyboard` 仍是 03 固定版；下列两个入口每次从当前提交导出，记录到 04 分区。

```powershell
node bench/rc4/host/verify.mjs candidate-recipient   # K4
node bench/rc4/host/verify.mjs candidate-keyboard    # K1 和保留的 K2/K3 断言
node bench/rc4/keyboard/replay.mjs "<Evidence 单轮目录>"  # 离线重读，产品断言失败仍非零退出
```

`recipient.mjs` 只导出场景，不是独立实验室入口。由隔离驱动传入同一临时配置的主连接、逐次身份检查以及仅在 peer 用例开放的第二连接。不手工启动，不在宿主机运行窗体。

- 同一 PID 内主窗与同标识副窗，两个真实文本框。测试通过浅层树定位容器、点击内层文本框。销毁、恢复、重建和移到副窗都由公开按钮触发，不写靶子状态。
- 先在 text1 按 F8，切到 text2 后松开并普通输入 `k4`。只允许 text1 收到 F8，两个文本变更只能是 text2 的 `k`、`k4`。每步在不遍历编辑框的情况下观察焦点。
- 同框重复按下只欠一次，额外松开不派发。两框同键按下后切回 text1，要求先释放 text2、仅剩一条提醒，再释放 text1。未持有、另一连接、另一窗口必须返回 `INPUT_NOT_HELD`。
- 销毁、同名重建、移出原窗都先在两框按同键，再使最新目标失效，第一次松开只能报 `WINDOW_CHANGED`、不得改投，下一次才可释放较早的记录。核对真实 HWND 与窗体归属，不把重建当作已观察到句柄复用。
- 每组完成后另发可辨认的程序错误，再观察有无迟发和残留。最后同键再按再松。预期错误在调用内捕获，以免程序清理掩盖原有记录。
- `recipient-guard.mjs` 核对动作边界、逐条消息、窗口及控件、焦点、扩展位、提醒和错误码；上层仍须验证运行 ID、归档、补丁、唯一服务、双方清理与图片。真实证据与离线判据分开保留。
