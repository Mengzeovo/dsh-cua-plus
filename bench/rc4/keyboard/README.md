# 双输入框回归：真实窗口的显式释放和异常清理

本单只测 K1 和 K2/K3 的共同基线。固定后端 `7cc40ad1df02a3c6305cb5eb20ca5eb8759b9fb9`，不是把测试代码的 HEAD 当作后端。未修复时应看到红灯，而不是让这个入口退出 0。

## 启动前

先遵守 [隔离宿主说明](../host/README.md) 的所有前置和授权要求。在当前映射下，专用 Windows 主机上的干净独立 Git 工作树须可访问固定提交，主工作树提供已配置的只读共享 `plus` 和原验收技能。无需实验副本、个人目录或旧进程。需要 Node 24、npm 配套离线缓存（含锁内 esbuild 和 win32-x64）、.NET 10 SDK 与已缓存的 NuGet 依赖。不自行为缺失项安装或联网。官方宿主中另只取随附 pnpm 11.28.5 的清单、入口、JS 主包和 worker 共四个固定哈希文件。临时 home、store、缓存全在本轮 ID 内，只允许本次 link:。链接前在该副本核对 offline=true、ignore-scripts=true、update-notifier=false 及实际存储路径。

```powershell
node --test bench/rc4/host/guard.test.mjs bench/rc4/keyboard/guard.test.mjs
# 只有已告知、获本次独占权并确认允许临时旁置时才能执行；每次自动跑新 Doctor
node bench/rc4/host/verify.mjs plus-keyboard
# 本地只读，使用上面 Evidence: 输出的单轮绝对目录
node bench/rc4/keyboard/replay.mjs "<Evidence 目录>"
```

从 Git 固定提交导出构建输入到当前工作树全新 `bench/tmp/<id>/plus`，在该目录离线执行 `npm ci --offline --legacy-peer-deps --ignore-scripts --no-audit --no-fund`，按锁文件只从本地还原并执行 `node scripts/build.mjs`。在主工作树 `.scratch/rc4-sync/evidence/03/<id>/` 生成构建日志、Doctor、原始来宾回执、汇总和图片。只读共享只传送本轮 `transfer` 归档，只有白名单中的运行文件进入来宾 `%LOCALAPPDATA%/<id>`。临时 home 仅链接本次 Plus 副本；逐次校验唯一服务路径、PID、启动时间、实际启动补丁、桌面和靶子。

## 判读

- `report.json` 的 `build.backendRevision`、`build.driverRevision`、`build.inputs` 和 `build.files` 分别记录来源和摘要；`guest.build` 在来宾重算载荷，`guest.runtime` 记录单独的官方宿主。不要用 `runtime.exe` 当作 Plus 进程身份。
- `guest.keyboard` 记录目标标题、窗口 ID、控件 HWND、初始树、每一步派发原文和提醒。`events` 的 `seq` 是独立窗体顺序，`WindowMessage` 值为 `接收者:VK:方向:扩展位`，`focus` 是当时焦点。仅在第一次点击前读取一次 maxDepth=2 的树，命名容器 text1Target 和 text2Target 完全由对应原生输入框覆盖。点击容器中心后以实际文本框的 MouseDown、GotFocus 或既有焦点及独立 HWND 核实命中，不把容器 ID 当作接收者。Shown 后到首击前不得有焦点变化；此后用窗口截图和焦点事件观察，不再遍历编辑区。依次核对 `text1.png`、`text2.png`、`explicit.png`、`after.png` 是同一随机标题，焦点标签和高亮分别为 text1、text2、text2、text2。
- F7 同框各一次，F8 只应在 text1 成对，松开时焦点仍在 text2，提醒立即清空。`explicit` 在故意报错之前独立计算，后来的补发不能修正这个结果。随后在 text2 依次按 F9、普通回车和小键盘回车，核对三项持有；`rc4_keyboard_cleanup_probe` 之后严格要求小键盘回车、普通回车、F9 逆序各一次，且没有迟到的 F8 或残留提醒。
- 错投、漏发、重复、迟到、提醒有误均不是通过。完整现场即使有缺陷，仍须保住 `verdict` 各项和原始消息；产品断言为假时真实入口及离线重读都须非零退出。未见识别码、失焦、观察扰动、靶子或环境身份不符、数据缺失、清理异常不得当作复现。退出 0 仍需人工核对图片。

## 收尾

正常和失败路径均关闭本次靶子与连接，只清理本轮主机 `transfer`、独立构建目录、来宾 ID 目录。核对 `hostCleaned`、`cleanup.cleaned`、空的 `cleanup.remaining` 及原安装指纹未变，再重读三份 JSON 和四张 PNG。中断、忙、锁定、归属不明或缺清理回执时立即停测，按验收技能逐项核对 PID、路径、命令行与创建时间，不重放，不按名称杀进程。单轮或旧版证据不能代替同一候选的两次同因实测。

## 05 · 双回车独立配对

先遵守上面的授权、宿主、预检与清理要求，以及 [K4 的复核步骤](recipient.md)。仅限已审查、包含最新集成尖端的干净 `rc4/t05` 工作树。以下为窗口键盘任务，不是需要系统鼠标的 05 基准。按次串行，**每轮**先重读回执、确认清理并核对图片，才可继续。中转和原件限 `.scratch/rc4-sync/evidence/05/<id>`。

```powershell
node --test bench/rc4/host/*.test.mjs bench/rc4/keyboard/*.test.mjs
node bench/rc4/host/verify.mjs enter-keyboard   # 原 03 序列，后端改用本单当前提交
node bench/rc4/host/verify.mjs enter-pairs      # 同序列，再在同一 text2 上独立逐步验证 K2、K3
node bench/rc4/host/verify.mjs enter-recipient  # 同一候选重跑 K4
node bench/rc4/keyboard/replay.mjs "<单轮 Evidence 目录>"
```

`enter-pairs` 的 `guest.keyboard.baseEnd` 之前是原始序列，之后 `pairs` 按动作保存调用原文、独立截图观察的提醒与事件边界。前四组交换按下和显式松开顺序；另两组只松一个就报错；反向按下后只报错并再次报错。`reverse` 要求两种逆序清理都正确。快捷键必须拒绝同键和别名、允许另一回车；修饰键组必须保留 Shift 占用。每次捕获预期拒绝均在调用内完成，不让异常清理掩盖持有。

`WindowMessage` 的 `enter`、`shift` 是靶子在收消息时通过 `GetKeyState` 观察到的高位，不是辅助程序的内部集合。两种回车共用 VK 13，扩展位取自消息位 24，另一回车还在时高位必须为 1。逐张核对四张基线图和按组命名的九张图：同一随机标题，首张 text1，其余 text2。`enter-recipient` 使用原 K4 判据和图片。取消和断连另由原生检查覆盖，不以这些程序错误代替真实断连。
