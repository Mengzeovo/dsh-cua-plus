# 09 · 临时 UWP 内容窗口（仅离线准备，不能判整项通过）

原生类名检查、离线守卫和同源原生测试副本均不替代公开枚举、有效框架观察和 WinForms 对照。当前没有登记适配器或实测结论。

## 干净独立检出：仅离线复跑

在 Windows 工作树根目录，用 PowerShell 7.4+、Node 24、.NET SDK 10 和现有 NuGet 缓存。构建靶包另需 VS 2019 UWP C++ 14.29.30133、Windows SDK 10.0.22621.0 和 Framework 4.8 x64 编译器；工具缺失就停止，不下载安装。

```powershell
node --test bench/rc4/uwp/guard.test.mjs
pwsh -NoProfile -File bench/rc4/uwp/check-native.ps1 -BackendRevision 7cc40ad1df02a3c6305cb5eb20ca5eb8759b9fb9
pwsh -NoProfile -File bench/rc4/uwp/build-probe.ps1   # 另需 Framework 4.8 x64 编译器；只编译
$id = 'rc4-' + [guid]::NewGuid().ToString().Substring(0,13)
pwsh -NoProfile -File bench/rc4/uwp/build-fixture.ps1 -RunId $id
node bench/rc4/uwp/verify-fixture.mjs $id
```

- `check-native.ps1` 仅从指定 Git 树导出原生工程和锁文件，把副本的入口换为 `NativeChecks.cs`，锁定离线还原；执行的只有类筛选真值检查，不创建窗口、不启动提供方。不指定修订时读工具 HEAD。13 必须另传冻结的后端提交并重新取证。
- `build-fixture.ps1` 在 `.native/<id>/` 编译 UWP、生成清单和图标、MakeAppx 验证未签名包、逐项比对包内字节，再编译独立见证器。ID 只用于离线构建，不能冒充来宾运行 ID。只允许全新目录。此处没有注册、安装、签名、启动或清理系统状态的命令。
- `guard.test.mjs` 的合成记录仅用于污染测试。实际取证不得传入手工日志、伪造类、旧 ID、替代程序或模拟回执。

## 历史预检只读复算

`admission.mjs` 仅导出 `replayAdmission(doctor, probe)`，输入是同轮预检两份 JSON 解析后的对象（不是构建目录下的 `probe.json`）。可用 `node --test bench/rc4/uwp/admission.test.mjs` 跑合成反例。复算原件前另核对外层两次退出码、运行 ID 与控制器原始输出；函数只检查记录间一致性，不认证来源、时效或授权。

现场无效为 `invalid-observation`。在有效记录内，任一来源的限制值优先记 `restriction-observed`（保守停，不推断 Windows 最终策略）；Appx 命令或 x64 运行库证据不齐为 `dependency-unverified`。可确认本机 `AppModelUnlock.AllowDevelopmentWithoutDevLicense` 为 DWORD 1 且其余所查项无未知或限制时，仅记 `developer-setting-observed`。缺值不算肯定值，旧许可证查询不作判据；其余为 `permission-unknown`。**所有结果均止于本次记录，不允许据此登记或激活。**

## 同窗分层判据（仅测试边界，尚无来宾回执）

- `build-probe.ps1` 只编译不执行：固定 `7cc40ad1`、原生树 `c977f182`，锁定离线还原。只在新导出的原生副本用 `Witness.cs` 替换程序入口，附加 `UwpResolve.cs` 和来源常量。`Windows.cs` 原封不动；`DesktopWindows.Eligible` 只在原返回前插入一行，类名读取成功时旁录实际 HWND、PID、TID、会话和类名，不替换条件、结果或异常。`probe.json` 记录驱动、输入、插入次数、改前改后摘要和两个 x64 EXE。脏树构建标为 `uncommitted`，不准入。真实 Plus 单独按同一后端构建，不带旁录。
- 将 `receipt.build` 留给无插桩 Plus；`receipt.resolveBuild` 来自本次单独编译的测量值。必须用这同一批 `Witness.exe` 和 `UwpResolve.exe`，不要混入靶包构建时另编的同名文件。适配器以后须以清单复核实际脚本、二进制、依赖和路径，核对两端进程 PID、启动时间和退出码。两个工具都只能在已核验原根的 `bench/rc4/uwp` 下运行，参数相同，不接受窗口 ID。`SpecialFolder.LocalApplicationData` 必须仍指向控制器原父目录；由此得出的根要等于 `DSH_INSTALL_ROOT`，而环境变量 `LOCALAPPDATA` 必须已重定向到根下 `home/local`。真实来宾的 Known Folder 行为尚未验证，若也被重定向即停止，不尝试备用目录。
- `target.probe(command)` 与 `sample(kind)` 分属两个已核明的子进程，逐行应答。先在公开端取得本轮两项授权，然后按 `watch → 独立 core → 公开 getWindows → resolve → 独立 core → finish` 记录；每条命令和结果都要留原件。`watch` 开始仅本轮 PID 的 WinEvent 监视；`resolve` 自行找窗并以前后复读包围真实 `Windows.Resolve`，只在新的空 `AppState` 调用一次。应用元数据来自已核明的进程 AUMID，不发授权、不启动应用。`finish` 复读、结束监听并记录相关事件。异常路径须由适配器关闭管道、收取退出及错误，不能重试拼接。
- `checkObservation(p, subject, { build, probe })` 要求全过程同一 PID、启动时间、TID、HWND、会话、包身份和观察进程代次，所有采样为同一可见、非遮蔽（DWM cloaked=0）、非工具、正尺寸的根窗，独立事件含第二视图可见。任一隐藏、销毁、改挂、重新创建、显示或遮蔽变化、监听失效、身份未知或有缺段均不得通过。WinEvent 是异步通知，不是原子快照；仍须交叉核对原始生命周期、进程和时间线，无法排除间断就判缺证。
- 只有未缓存、恰好一次到达同窗类名判据且返回原有不合格窗口异常才计 `nativeExplicit: uncached-class-rejection`。公开显式解析**未触发**（`explicit: not-triggered`）；不产生公开 ID。旧记录无原生段和测量时仍为 `unverified`。这里只能产出分层结果，不能证明部署、加载、权限或清理通过。冻结修订须另审定源、重新构建及取证。

## 拟接入契约（尚未登记公共入口）

公共入口未来只可静态登记 `plus-uwp`，复用 02/03 的预检、独立 rc.4、专用临时目录、唯一 Plus 服务和试验后复查。仅按独立运行 ID 打包当前工具修订的 `scene.mjs`、`guard.mjs`、本次独立编译的双进程见证工具和所需白名单依赖、 `uwp/` 下六个载荷（`AppxManifest.xml`、`UwpFixture.exe`、四张 PNG），以及已有的受控 WinForms harness。命名空间 `Dsh.Cua.Uwp.<id>`，应用为 `!App`。保存工具与后端修订、构建输入/补丁/清单和包摘要、宿主及来宾实际加载摘要、PID/启动时间、授权、原始事件与清理回执。不得把整个 `.native` 或旧构建装入本轮。

1. **本轮已获范围授权，尚缺来宾既有许可的肯定证明，也没有登记适配器。** 负责人已同意本轮专包仅在指定独占 Win11 来宾、现有许可和依赖齐备时，以当前用户及本轮唯一身份临时登记、激活、见证和清理；同意下述显式路径分层。未证实允许松散包登记时即停止，不试登记。另须确认已具 x64 `Microsoft.VCLibs.140.00` 及 `_APP` 运行库、同名包/进程/数据零残留。不得更改开发者模式、策略、证书、共享、运行库或原版环境。未签名 APPX 只是核验产物。后续不同运行须各自核实授权和准入。
2. 靶子通过 `CoreApplication::Run` 创建主视图，约 30 秒后申请第二个视图；其激活约 15 秒后请求系统显示独立视图。主视图设 90 秒退出计时器，不得把计时器当退出证据。程序只写其自身 `LocalState/view-<tid>.log`（UTC FILETIME、PID、TID、阶段）；不自行创建窗口类、不强制显示或改变父窗口。系统可能在挂接前从未让 CoreWindow 可见，未捕捉必须报告证据不足。
3. `scene.mjs` 只导出 `observe({cua,id,receipt,recheck,target})`，不是验收入口。未来适配器固定 `target.subject={id,aumid,pid,start,sid}`（进程启动 UTC DateTime ticks 字符串，非 FILETIME），先核对实际清单、进程路径、会话及摘要，再提供只读 `waitForSecondary()`（有截止时间，等真实 `second-activated`）、`readLog()`（原始非空事件行数组）、`sample(kind)`。后者只向本轮受控 `Witness.exe` 写 `frame` 或 `core`，读取一行 JSON；参数依次为本轮 ID、PID、启动 ticks、完整 AUMID。无输出、错误或身份错位即失败。见证器仅核验本次专包、窗口与有关框架，无输入能力。公共 `recheck` 必须覆盖这些受控进程；只准本包及本轮普通 WinForms。
4. 公开 `listApps → getApp → getWindows` 须在同一真实可见顶层 CoreWindow 前后两次独立采样内完成窗口枚举。核对类、线程、启动时间、会话、非工具窗、正尺寸、根窗口和生命周期；采样只构成保守包围，不能声称无间断监视。列表须恰好为对应宿主框架；用新颁发的原 ID 选中、读树，另核对普通 WinForms 的随机标题、首控件与 Shown 事件。若应用已关闭、身份不明、时序冲突、漏列或多列，不能通过。
5. 只按上面的同窗分层判据记录未缓存显式拒绝。若公开枚举反而列出目标，保留为疑似漏拦；不得从 HWND 拼造、跨后端借用 ID，或把普通失败、超时、未触发解释为过滤通过。
6. 适配器必须在所有出口保存失败证据，核实仅本次进程已退出、事件已保存，再按精确本次包身份清除登记、核对包数据和双端本轮目录，核验原来宾与可重读回执。残留、忙、锁定或归属未知立即停，不批量结束进程。整组条件未齐时，09 与 13 的此项均不能验收。
