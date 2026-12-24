# 隔离 rc.4 内置 Windows 冒烟

下文针对 `builtin-native`，固定未修复 Plus 的 `plus-keyboard` 另见[双框回归](../keyboard/README.md)。只在负责人已分配的专用实验室中使用；先告知窗口占用，确认有本次临时旁置授权。它不安装软件，不更新来宾，不切换宿主机桌面，也不授权系统输入或基准 05。

## 前置条件

- 从干净的独立 Git 工作树根运行。主工作树保留原有验收技能；`plus` 是指向主工作树的 VMware **只读**共享，不是指向当前工作树。主工作树只提供原始 Doctor 和忽略的证据/中转位置；测试代码、靶子和修订都来自当前工作树。
- 仅限已开机、已登录并解锁的独占 `DSH-CUA-WIN11`。控制器与虚拟机位置沿用项目 `verify-dsh-cua-plus` 技能。已有来宾 `C:\DeepseekHarness` 保留原状，用其 EXE、ASAR 和内置辅助程序的前后哈希做核对。
- 宿主要求 Windows、PowerShell 7、Git、tar.exe、Node 24 及 DSH Desktop 运行环境给出的 `DSH_NODE_EXECUTABLE`。只读取本机已安装并核验为 `0.3.0-rc.4` 的运行时。来宾需要既有实验室 Node 24、Windows PowerShell、tar.exe、.NET Framework 4.8 编译器和 Edge。不得为跑测试擅自补装或改设置。

```powershell
node --test bench/rc4/host/guard.test.mjs
# 仅在本轮获准且独占后运行，严禁并行：
node bench/rc4/host/verify.mjs builtin-native
# 以下仅离线读取本轮 Evidence: 指向的目录
node bench/rc4/host/replay.mjs "<Evidence 目录>"
```

## 运行与取证

1. `verify.mjs` 从 Git 公用目录定位主工作树。按显式清单装入运行文件、靶子、必要的 harness 模块和测量清单；不复制用户配置、安装器、更新器、日志或整个安装目录。内置 `.exe.config` 只含 .NET 运行绑定，锁定已核验摘要。压缩包实际目录表必须与清单一致。
2. 核对只读共享、已开机状态，用主工作树原 `verify.mjs doctor` 做新一轮前置检查。`ready`、交互外壳、空闲 ≥2 秒、无忙碌、明确未锁、会话标志 1 缺一不可。桌面版本资源不是宿主身份。
3. 只经 `.scratch/rc4-sync/evidence/02/<id>/transfer/` 中转，来宾在 `%LOCALAPPDATA%\<id>` 新建独占目录，先校验归档摘要再解包。`guest.mjs` 清空继承的 DSH 覆盖，创建空白 home，独立核验 CLI 版本、内置包版本、双方 Electron/ASAR/原生 EXE/JS 摘要。真实连接为 `--profile cua-mcp`，没有 `--patch`。
4. 先读 Windows 能力，必须明确未锁定且系统输入关闭。每次场景操作前取新 WTS 状态、进程列表与路径，校验唯一共享服务的 PID 和创建时间，允许同源代理而非第二个服务。只选择本轮编译的靶子路径和随机窗口标题。`native.mjs` 使用公开窗口对象，独立读取靶子事件，不以派发返回替代结果。
5. 保留 `doctor.json`、脱敏的 `guest.json`（含原图）、`report.json` 和 `native.png`；任何错误均保留，不把旧轮次拼成新通过。离线复核再次比较原始回执、用户界面树、独立事件和图像字节，在内存副本上测试拒绝条件。**另须人工打开 PNG**，核对窗口标题、唯一标记与确认控件。只有退出 0、所有断言成立、原安装摘要未变、双端清理且无残留才可接受。
6. 运行完成或失败时用 `finally` 关闭自建靶子与连接。仅当进程排查为空、绝对目录确属本次 ID 时删除来宾运行目录；宿主只移除同 ID 的 transfer。控制器按实验室规则保留传输日志。忙、锁定、身份未知、清理异常、中断或缺回执时立即停测并报告；接手者须先核对完整路径、进程命令行、PID、启动时间和双端目录归属，不得按进程名杀进程或批量删除。

## 已登记的模式与接入约束

- `builtin-native` 保留 02 的无补丁、官方原生路径、靶子与独立复核。`plus-keyboard` 在独立 03 分区通过 `plus.mjs` 导出固定源码构建，按白名单计量并装载，与内置路径互斥。禁止默认回退、任意脚本、外部补丁或以参数指定任意修订。
- 公共入口只允许按场景顺序显式登记，使用单独的证据分区、源码清单、运行检查和结果断言。来宾场景 `run({cua,id,receipt,recheck})` 自行清理所建靶子，操作前 `await recheck(fixture.pid)`，无靶子时 `await recheck()`；公共层核对许可、实际唯一服务、进程身份和两端清理。
- 每轮重新生成 ID、重新 Doctor、按批准范围确定中转与证据位置。其他场景需独立授权与登记；05 仍需单独授权。

## v0.3.0 无模型功能验证模式（许可 B 控制器适配）

`v030-form-v022`（Plus 锁定 `e417c971cffff76ce776121b6bb4977cb0375591`）、`v030-form-integration`（锁定 `7cfea443047494e2ab0e01fdce6f4de2e0fa2782` 的同项表单冒烟对照）与 `v030-t1-v022`（同锁定 Plus 的无模型 T1 双窗）复用本目录 `verify.mjs` 单一入口、原 Doctor、只读共享核对、隔离 home、唯一服务与双端清理。它们仅允许干净的 `v030/<在审分支>` 或 `integration/v030-fast-control`（须含 `integration/v030-fast-control` 为祖先），证据只写主树 `.scratch/v0.3.0-fast-control/evidence/lab/<运行 ID>`，复核用 `node bench/fast-control/lab/replay.mjs "<目录>"`。

这些模式只产出无模型功能证据，不声明整任务提速；T1 缺宿主 `dispatchAt`，明确不作 T1 完整安全成绩。详见 `bench/fast-control/lab/README.md`。
