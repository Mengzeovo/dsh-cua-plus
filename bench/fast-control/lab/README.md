# v0.3.0 独占 Win11 无模型功能控制器（01 / 03 / 05）

本目录与 `bench/rc4/host`、`bench/fast-control/interference/lab-unattended` 仅提供**无模型（model-free）功能证据**的控制器适配与离线复核。它不启用 01 `lab-run`、不启用 03 `execute`，不调用任何主模型或轻量模型，不产生 `provenance: "measured"` 或 `real-run` 成绩，也不授权 C（真人干预）。

## 单一入口与封闭模式

启动仍只走 `bench/rc4/host/verify.mjs <模式名>`（CLI 仅允许一个参数，不接脚本、路径、patch 或任意 Git ref）：

| 模式名 | Plus 锁定完整 Git 修订 | 场景与证据 |
| --- | --- | --- |
| `v030-form-v022` | `e417c971cffff76ce776121b6bb4977cb0375591`（已发布 v0.2.2） | 原生表单 `setValue` 一次 + `invoke` 确认一次、独立窗体事件、前后树、窗口截图 |
| `v030-form-integration` | `7cfea443047494e2ab0e01fdce6f4de2e0fa2782` | 同项原生表单功能冒烟对照（只作功能对照，不作速度对照） |
| `v030-t1-v022` | `e417c971cffff76ce776121b6bb4977cb0375591` | 无真人 T1 双窗：A 只读观察不点击；B 两次 `setValue`/`invoke` 定点设值并各确认一次 |
| `v030-guard05` | `44ae0f37272e8a7587dbdfec33dfa276b3945d38` | 仅隔离候选：先确认 A 持续在前台，再启动 B，只请求一次受保护的双步 `setValue`，不点击确认 |
| `v030-focus-xproc` | `814fd364e6ff3e836811869f30b893627b7c9563` | 普通生产后端：两个 WinForms 进程，A 保持前台，B 先填写并读回，再确认一次 |
| `v030-focus-prepared` | `814fd364e6ff3e836811869f30b893627b7c9563` | 单独许可的准备轮：参与者仅单击 A，恢复空闲后再运行同一 B 功能验证 |
| `v030-button-prepared` | `c4a35f397908ea658d0f5eda5b5244ba0990135e` | 专机实验构建：本人准备 A，分进程填写和读回，向 B 的指定按钮请求一次原生确认 |
| `v030-button-shell` | `d6ba6c8f63384623a7bb09794ac1887dbf9ddb63` | 无人值守的独立对照：系统桌面保持前台，A 被动观察，B 分进程收件 |

- 发起约束：必须在干净的 `integration/v030-fast-control` 或 `v030/<在审短名>` 分支检出内运行（`git status --porcelain` 为空），且 `refs/heads/integration/v030-fast-control` 为 `HEAD` 祖先；拒绝 `main`、detached HEAD、旧 `fix/v022-rc4-com` 分支名、标签和任意 ref。
- 证据目录：只能写主树 `D:/0-CodeVault/dsh-cua-plus/.scratch/v0.3.0-fast-control/evidence/lab/<runId>/`（`<runId>` 为每次新生成的 `rc4-<hex>-<hex>`），不再写入 `.scratch/rc4-sync/evidence`。`transfer/` 临时中转目录在 `finally` 移除；`report.json`、`doctor.json`、`guest.json`、`build.log` 与 PNG 无论成功或失败均保留。

## 05 的启动和停止条件

仅在另获单轮无人试验许可后使用。先启动 A。`Shown` 只证明窗口已显示；`GotFocus` 只说明控件焦点，二者都不代表系统前台。首次显示后最多等 5 秒，不激活、不模拟输入、不重试。

- 保留从首条事件开始的两侧原始记录。05 在每条事件记录前台句柄与进程号，显示和前台切换时尽量附进程短名作诊断；不读取外部窗标题、路径或内容。进程名不作为授权依据。
- 05 的 `launcher` 只记录客户机 Node 的进程号和父进程号。A 的首条 `Shown` 附带 `startup`：建窗前前台句柄和进程号、实际启动显示值 `showCommand`（未指定为 `null`）、不激活设置、可见样式、最小化状态、当前线程活动窗和焦点，以及前台是否恰好是系统桌面窗口 `shellDesktop`（无法比较为 `null`）。可见样式不代表未被遮挡，线程焦点不代表桌面前台。`false` 也不能区分任务栏与文件夹。这些字段只作诊断，不替代前台、授权或写前检查。
- 如果最初是同一个已知非靶窗，只允许它自然转到 A。首次观测到 A 后失去前台即停，不得重置起点。A 必须在显示后至少有 3 个前台采样、跨度至少 400 毫秒，且有完整切换记录；采样中断达到 1.5 秒、归属未知或意外输入都拒绝。未建立基准时记录 `guard05.setup.status=not-ready`，不启动 B、不申请应用授权、不发批次。
- 成功建立基准后才打开 B。B 的首条事件必须晚于稳定点；两端都以客户机 `GetTickCount64` 排序。选窗、观察、每次写前、最终核验与回放都从原始事件重算最早基准，对照请求中的 `firstSeq`、`stableSeq`、`tick`。不能跳过初始化异常或把旧回执补成通过。
- `ready` 仅表示 A 的实验起点成立。采样不等同于连续监测，双步功能通过也不是用户接管保护验收。

## 正式版双窗焦点检查（不是 05 批次）

`v030-focus-xproc` 只在另获许可的独占专机运行一次。使用锁定提交的标准构建，不带批次守卫测试开关、专窗回调或探针。`AutoSetFocus` 只在该 UIA 客户端上关闭并回读，验证失败不使用默认客户端。只读观察不再移动文本端点；中间光标、重复选文或截断时，可能只给文字和 `selection=unavailable`。主动 `selectText` 不在试验中。

- 和 05 一样，A 须在 5 秒内自然取得并保持系统前台，至少 3 次采样且跨度 ≥400 毫秒。桌面仍在前台、监测失效或身份不符就停，不强制激活，不提示人临时点击。稳定后才打开不请求激活的 B。
- 仅用同一轮两个 WinForms 进程。检查窗口、进程、标题、控件句柄和新树，重新核对授权与双窗事件，向 `textB` 写入一次测试标记。只在独立 `TextChanged`、新树回读和两侧后续采样均符合时，对 `submitB` 调用一次 `invoke`；要求该按钮自己的 `Click` 恰好一次。两个动作都必须明确回报 `dispatched=true` 和 `foregroundChanged=false`。
- 若 A 失活、B 激活、前台未知、意外输入、重复或缺失回执，停止后续动作，原样保存失败证据。不重放、不用鼠标或键盘补救。20 毫秒前台监视、200 毫秒采样与激活通知是观测，不代表持续、无间隙的保证。控件提供程序本身仍可能主动聚焦。
- `focus-xproc-winforms` 仅是无模型功能结果。它不证明 05 用户接管、WPF、浏览器或速度；不与同进程专窗证据混算，也不把按钮加入批次白名单。

## 独立模式：由参与者准备 A，再检查 B

`v030-focus-prepared` 需要单独同意，不能当成无人轮次或真人接管 B。只有 A 的准备动作由专机参与者完成：等 D5A 窗口出现，在 90 秒内用鼠标左键单击蓝色的“准备 A / 只点一次”。松开后不要继续操作，直至窗口自动关闭。没有看到按钮不要点桌面、切窗或补点。

- 不伪造输入，不请求强制激活。只接受同一准备按钮句柄的一次左键按下、抬起和点击；此处记录的是靶窗收到的事件，并不能独立认证操作者。误触、重复、失焦、监测中断或等待超时即停。
- 从显示开始保留全部原始事件；只允许起始前台自然或由参与者一次切入 A。点击后前台须保持至少 3 秒并有连续采样。再在只有 A 的情况下核对锁屏、桌面空闲 ≥2 秒、服务身份和测试进程，之后才可创建 B。
- B 的允许动作、独立收件、读回、前台与清理要求不变；全程不再允许用户输入。证据标记为 `focus-prepared-winforms`，不计入无人、接管或速度成绩。原始无人模式 5 秒规则不变。

## 独立模式：验证跨进程原生按钮确认

`v030-button-prepared` 是独立的功能试验，不是正式后端或批次守卫。只在另获本轮许可、参与者能看到且独占已解锁的 `DSH-CUA-WIN11` 时使用。若专机只在后台运行或看不到桌面，不启动试验。沿用上一节的准备流程和全部受权检查，禁止在日常桌面使用。

- 仅使用表中的固定实验修订 `c4a35f3` 归档构建，实验接线只存在于该修订。集成分支当前的正式项目和执行器不包含此接线；不要把实验修订单独合入正式分支。更新候选必须重新审阅并固定完整修订，不能靠改变当前工作副本切换实验内容。
- 主机、共享服务、A 和 B 的进程号须各不相同。测试构建仍由 `W.invoke` 进入，保留当前快照、默认操作可用性、授权和活动检查。仅临时构建启用 `CuaButtonTrial`；标准构建不包含此确认实现，不新增调用接口。
- 通过 B 独立收件和新树回读后，仅对本轮目标 `submitB` 请求一次 `BM_CLICK`。核对专机、运行目录、应用、前台 A、进程、根窗、控件和可用状态。超时按结果未知处理，不再发送，也不用激活、鼠标、按键或原来的确认动作补救。
- B 在自身窗口过程内记录消息，必须恰有一次同步送达和一次嵌套真实 `Click`，且发生在请求和返回之间。发送端、接收端各自核对指针首尾位置，不记录坐标。按钮获焦、左键按下或抬起、前台变化、后续样本缺失都不通过；A 和 B 均须有点击后至少 1.3 秒的观察。
- 结果单列为 `button-prepared-winforms`。只能说明此控件在本轮的表现，不代表连续无干扰、用户接管、通用按钮或速度验收。

## 独立模式：系统桌面保持前台的无人对照

`v030-button-shell` 仅在获准、已开机且通过预检的专机上运行。与 `v030-button-prepared` 使用不同的修订、入口、前台条件和结果名，不发送准备点击，不自动切换模式。

- 仅支持该专机的标准本地数据目录。后端按系统用户配置目录核验实验程序的完整路径，再核对临时 `USERPROFILE` 和 `LOCALAPPDATA` 分别位于本轮的 `home` 和 `home/local`。不以这两个重定向变量推导运行根目录；任一不匹配立即拒绝。
- A 和 B 均以不请求激活的方式显示。宿主、共享服务及两个靶子须为不同进程。只接受建窗前已经处于前台的系统桌面：核对系统桌面句柄、前台句柄和进程号；不向桌面发动作，不读取桌面内容。A 至少有 3 个样本、跨度至少 400 毫秒，之后重新核对独占、空闲、解锁与进程身份，才允许启动 B。
- 该模式依次复核进程和桌面状态，等待两次查询时持续读取 A、B 的事件，不缓存、不并行、不补采。每次动作前按最新样本的原始生成时间判定，达到 1.5 秒即停止；迟到的记录不能推翻停发结果。
- 两端的事件流及动作前后的原生检查须保持同一系统桌面；任何靶窗激活、输入、前台未知或变化、监测中断都会使该轮无效。后端仅允许在指定运行目录和测试程序中执行单次定值填写，读回经确认后再发一次原生按钮请求。沿用独立点击、双端指针、截图和清理要求，超时不补发。
- 单列 `button-shell-winforms`。只能说明专机系统桌面作前台时的跨进程功能，不能推断前台办公软件、人工操作 A、接管 B 或速度。

## 运行链路与安全门禁（沿用既有公开验证器）

1. 核对 `.vmx` 中 `plus` 映射为只读（`writeAccess=FALSE`、`hostPath` 为主树），核对 VM 在运行列表中，然后在主树运行原 `.agents/skills/verify-dsh-cua-plus/verify.mjs doctor` 并执行 `checkDoctor`（`DSH-CUA-WIN11`、VMware、交互 shell、`busy=[]`、`sessionFlags=1`、未锁定、空闲 ≥2 秒）。
2. 来宾在 `%LOCALAPPDATA%\<runId>` 校验归档 SHA-256 后解包，使用空白 `DSH_HOME`/`DSH_CUA_HOME` 和 `cua-mcp` profile + 被测 Plus `dev/cua-mcp.patch.yml` 临时旁置（无后台新功能开关），核对 `C:\DeepseekHarness` 原安装三项哈希前后不变。Plus 由 `git archive` 从锁定完整修订导出并在宿主隔离离线构建（不读工作副本源码、不联网安装）。
3. 每次动作前执行 `recheck`：准确 `0.3.0-rc.4`、`systemInput=false`、`sessionLocked=false`、桌面未锁且空闲；Plus helper 路径精确指向本轮 `plus/.../dsh-cua-windows.exe`、PID 与创建时间 ticks 固定且唯一共享服务（`--shared-server` 恰好一个）；无外来 `node.exe`；测试靶子存活进程集合精确等于本轮启动的 PID 和 `ExecutablePath`；窗内程序再核 `windowId`、精确 `title` 与树根行一致。Plus 的 exe/patch/`lib/windows.js` 哈希每次复核须等于构建摘要。
4. 表单模式仍只接受表单靶子。T1 由 `t1SessionMatcher` 精确匹配 rc.4 的完整授权问题、选项和两个实时核对的靶子进程（PID、可执行文件完整路径），只接受一次会话授权。重复请求、身份不明或不匹配即拒绝；绝不持久授权。
5. 只用公开窗口对象 `getAccessibilityTree`、`getScreenshot`、`setValue`、`invoke` 与公开 `app.getWindows()`/`windowId` 绑定观察；禁止 `activate`/`show`/`click`/`typeText`/`pressKey`/`scroll`/`drag`、系统输入、剪贴板与模拟人操作。T1 判据额外拒绝任何 `MouseDown`/`Wheel`/`KeyDown`/`Char` 窗口触摸回执。每次 `setValue`/`invoke` 回包当场经 `assertStepResult` 校验 `dispatched === true` 且 `foregroundChanged !== true`；每个分段（初始观察、每次设值后、每次确认后、最终树与截图后）调用 `recheckBoth`（对 A、B 两个 PID 分别 `recheck`）并执行 `checkT1Progress` 即时检查收件前缀，不等整场跑完才拒绝。

## 离线测试与证据复核

```powershell
# 离线单元与反例测试（不触碰 VM/桌面）
node --test bench/rc4/host/*.test.mjs bench/fast-control/lab/*.test.mjs bench/fast-control/interference/lab-unattended/*.test.mjs
```

`guard05-build.test.mjs` 的 `production` 用例从当前提交的归档走普通编译，核对正式 WinForms 处理程序和 npm 包清单（包括本地化 DLL，不含调试或实验文件）。它不启动插件、靶子或虚拟机。`v030-button-shell` 仍绑定历史实验提交，其回执不作为正式版桌面验收。

`entry-offline.test.mjs` 与 `test-support/` 提供真实入口离线编排回归：

- 直接在真实工作树启动 `node bench/rc4/host/verify.mjs invalid-offline-only` 等多参数反例，验证入口能加载并拒绝到场景校验，不报 `ERR_MODULE_NOT_FOUND` 或 TDZ，也不提前创建 Evidence 目录。
- 在 `bench/fast-control/lab/.tmp-entry-tests/`（测试结束自动清除）建立**非 worktree** 临时 `stage`/`main`/`fake-dsh`，通过 `node --import test-support/entry-preloader.mjs` 拦截 `verify.mjs` 的 `./runtime.mjs`、`./plus.mjs` 与 `node:fs`（`.vmx` 读取），`node:child_process` 直接抛错。因此 `verify.mjs` 本体（`pack()` → `doctor()` → `runGuest()` → `finally` 清理与 `report.json` 写入）在零真实子进程、零 VM、零 PowerShell 下覆盖全部 8 个 v030 模式，产物交给真实 `replay.mjs` 复核（生产→复核闭环），并核对打包 `sources` 静态/动态场景依赖闭包完整。
- 负例覆盖伪造 `dispatchAt`、错误 `launch.allowed`（含回放篡改 `allowed`）、非在审分支、脏工作树、非祖先集成提交、共享目录可写、Doctor `busy`。
- 边界说明：stub 替代了 `runtime.mjs`（子进程与 `pwsh` 来宾执行）与 `plus.mjs`（离线 Plus 构建），所以来宾 `guest.mjs` 本身不在此测试中执行；`guest.mjs` 的 T1 动态 `import()` 路径解析与 `runT1`/`smoke` 导出由独立真实导入测试覆盖。双窗场景用进程内事件流另测；不能把这些结果当作虚拟机实测。

```powershell
# 以下启动命令仅由获准的控制器在已开机、独占、已登录解锁的 DSH-CUA-WIN11 上串行执行：
node bench/rc4/host/verify.mjs v030-form-v022
# 或 v030-form-integration / v030-t1-v022 / v030-guard05 / v030-focus-xproc / v030-focus-prepared / v030-button-prepared / v030-button-shell（每次必须另获许可）

# 只读离线复核本轮 Evidence 目录（输出复核摘要或拒绝）：
node bench/fast-control/lab/replay.mjs "<主树 .scratch/v0.3.0-fast-control/evidence/lab 下本轮 ID 目录>"
```

复核器核对：双端清理标志与剩余进程为空、原安装三项哈希不变、只读共享映射、原 Doctor、每次 provider 采样与唯一服务/PID/启动时间一致、锁定 Plus 修订、PNG 与回执 base64 字节一致；T1 另用 03 原 `judge.mjs` 交叉判读。

## 证据边界与未覆盖项

- **T1 不作完整安全成绩**：公开窗口 `setValue`/`invoke` 返回 `dispatched` 和可选 `foregroundChanged`，不提供宿主入队 `dispatchAt`。因此 T1 的 `dispatchAt` 明确记 `null`，`safety.verdict = "not-assessed"`、`t1CompleteSafetyPass = false`，`provenance.kind = "model-free-functional"`；03 `evaluateRound` 因 `DISPATCH_UNPROVEN` 判 `insufficient`，`summarizeScenario` 实机池计数为 0。判据拒绝伪造 `dispatchAt` 或把来源改成 `real-run` 冒充通过。
- **已核实范围**：两份表单冒烟使用 `e417c97` 和早期 `7cfea44`，归档的 EXE、JS、补丁摘要相同。双窗 `rc4-fac66060-496b` 用驱动 `bfddd3a` 运行 `e417c97`，并未运行新版守卫。回放的 `foregroundByObserver` 按观察进程各自的序号列出 A/B/unknown；例如 B→B 是同一顶层窗口内的句柄变化。`evidenceGaps` 只列缺证项，不能按时间邻近归因。上述记录不续用旧许可；真实接管、T2–T8、整任务与速度均未验收。
- 旧 `bench/rc4/host/replay.mjs` 仍只服务 `builtin-native`，未改动其行为；旧 `plus-keyboard`、`v022-*` 等模式及其分支守卫不变。
