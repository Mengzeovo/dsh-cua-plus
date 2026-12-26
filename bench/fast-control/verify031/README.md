# 06｜一次无模型 WinForms 快速任务（仅限独占 Win11 实验室）

仅允许已获许可的操作员在 `dev/v0.3.1-fast-control` 干净独立检出中执行。先告知用户将打开两个测试窗口。不要运行客户机脚本、手动激活窗口、使用日常配置或并发启动。

```powershell
node --test bench/fast-control/verify031/*.test.mjs  # 仅离线回执，无桌面
node bench/fast-control/verify031/verify.mjs doctor
```

预检复用主检出中未修改的 verify-dsh-cua-plus Doctor，检查 `plus` 只读共享、专机已启动、无人占用、已登录解锁、桌面空闲至少 2 秒。预检成功后，按授权 **一次只选一条**，每次都自动再次预检：

```powershell
node bench/fast-control/verify031/verify.mjs form
node bench/fast-control/verify031/verify.mjs delayed
node bench/fast-control/verify031/verify.mjs missing-receipt
```

从本轮 Git 修订离线构建 `scripts/build.mjs`，只在临时包将根导出指向测试适配器。正式 `lib/windows.js`、原生 exe 和 DLL 原样加载；适配器在原 provider 上加一次 `tools/execute` 监听。通过现有 `cua-mcp` 会话授权准确的双进程靶子，先观察 B，随后用同一 Agent 与取消信号调用一次 `cua_fast_form`。不直接写入、模拟确认、请求模型或回退到其他路径。宿主 rc.4 运行时只复制白名单；`DSH_HOME`、离线 pnpm 和链接安装只在客户机本轮目录。

前台必须持续是已识别的 Windows shell；A 是被动见证窗，不是有人打字的前台 A。B 的唯一值由 `TextChanged` 哈希和新树确认；按钮要求一次同步 `BM_CLICK`、嵌套一次 `Click`、无激活、焦点或指针异常、两窗后续采样。普通路径的状态文本由 Click 处理器按实际字段值生成。延迟路径只以请求文件出现为计时起点（不读取参数），3 秒后将字段可访问名从 `pending` 改为 `textB`；句柄不变，任务内必须观测到前后两态，实际收件时名称已就绪。缺回执场景保持原靶子不生成结果文本，只有恰好一次确认、无重发且任务报告 `unknown` 才通过停止检查；`verified` 仍为假。

核对控制台 `Evidence:` 指向的 `bench/results/runs/<id>/`：`doctor.json`、`build.log`、`guest.json`（含 `form.task`、`streams`、窗口树、授权、进程和运行时证据）、`a.png`、`b.png`、`report.json`。每轮必须退出 0、`ok`、`hostCleaned`、`cleanup.cleaned` 为真且 `cleanup.remaining` 为空，原安装指纹不变。失败、缺回执或清理不明立即停；核对本轮 ID、进程路径、命令行、PID 与启动时间，不得按名称杀进程。临时目录仅限独立检出和主检出各自 `bench/tmp/<id>/`（主检出仅传输归档）、客户机 `%LOCALAPPDATA%/<id>/`；保留本轮回执与控制器日志。

该结果不是 05 真人介入、模型、浏览器文档、完整 A/B/C 或速度验收。离线回放更不能作为 VM 成绩。
