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

- 发起约束：必须在干净的 `integration/v030-fast-control` 或 `v030/<在审短名>` 分支检出内运行（`git status --porcelain` 为空），且 `refs/heads/integration/v030-fast-control` 为 `HEAD` 祖先；拒绝 `main`、detached HEAD、旧 `fix/v022-rc4-com` 分支名、标签和任意 ref。
- 证据目录：只能写主树 `D:/0-CodeVault/dsh-cua-plus/.scratch/v0.3.0-fast-control/evidence/lab/<runId>/`（`<runId>` 为每次新生成的 `rc4-<hex>-<hex>`），不再写入 `.scratch/rc4-sync/evidence`。`transfer/` 临时中转目录在 `finally` 移除；`report.json`、`doctor.json`、`guest.json`、`build.log` 与 PNG 无论成功或失败均保留。

## 05 的启动和停止条件

仅在另获单轮无人试验许可后使用。先启动 A。`Shown` 只证明窗口已显示；`GotFocus` 只说明控件焦点，二者都不代表系统前台。首次显示后最多等 5 秒，不激活、不模拟输入、不重试。

- 保留从首条事件开始的两侧原始记录。05 在每条事件记录前台句柄与进程号，显示和前台切换时尽量附进程短名作诊断；不读取外部窗标题、路径或内容。进程名不作为授权依据。
- 05 的 `launcher` 只记录客户机 Node 的进程号和父进程号。A 的首条 `Shown` 附带 `startup`：建窗前前台句柄和进程号、实际启动显示值 `showCommand`（未指定为 `null`）、不激活设置、可见样式、最小化状态、当前线程活动窗和焦点，以及前台是否恰好是系统桌面窗口 `shellDesktop`（无法比较为 `null`）。可见样式不代表未被遮挡，线程焦点不代表桌面前台。`false` 也不能区分任务栏与文件夹。这些字段只作诊断，不替代前台、授权或写前检查。
- 如果最初是同一个已知非靶窗，只允许它自然转到 A。首次观测到 A 后失去前台即停，不得重置起点。A 必须在显示后至少有 3 个前台采样、跨度至少 400 毫秒，且有完整切换记录；采样中断达到 1.5 秒、归属未知或意外输入都拒绝。未建立基准时记录 `guard05.setup.status=not-ready`，不启动 B、不申请应用授权、不发批次。
- 成功建立基准后才打开 B。B 的首条事件必须晚于稳定点；两端都以客户机 `GetTickCount64` 排序。选窗、观察、每次写前、最终核验与回放都从原始事件重算最早基准，对照请求中的 `firstSeq`、`stableSeq`、`tick`。不能跳过初始化异常或把旧回执补成通过。
- `ready` 仅表示 A 的实验起点成立。采样不等同于连续监测，双步功能通过也不是用户接管保护验收。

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

`entry-offline.test.mjs` 与 `test-support/` 提供真实入口离线编排回归：

- 直接在真实工作树启动 `node bench/rc4/host/verify.mjs invalid-offline-only` 等多参数反例，验证入口能加载并拒绝到场景校验，不报 `ERR_MODULE_NOT_FOUND` 或 TDZ，也不提前创建 Evidence 目录。
- 在 `bench/fast-control/lab/.tmp-entry-tests/`（测试结束自动清除）建立**非 worktree** 临时 `stage`/`main`/`fake-dsh`，通过 `node --import test-support/entry-preloader.mjs` 拦截 `verify.mjs` 的 `./runtime.mjs`、`./plus.mjs` 与 `node:fs`（`.vmx` 读取），`node:child_process` 直接抛错。因此 `verify.mjs` 本体（`pack()` → `doctor()` → `runGuest()` → `finally` 清理与 `report.json` 写入）在零真实子进程、零 VM、零 PowerShell 下完整跑通 3 个 v030 模式，产物交给真实 `replay.mjs` 复核（生产→复核闭环），并核对打包 `sources` 静态/动态场景依赖闭包完整。
- 负例覆盖伪造 `dispatchAt`、错误 `launch.allowed`（含回放篡改 `allowed`）、非在审分支、脏工作树、非祖先集成提交、共享目录可写、Doctor `busy`。
- 边界说明：stub 替代了 `runtime.mjs`（子进程与 `pwsh` 来宾执行）与 `plus.mjs`（离线 Plus 构建），所以来宾 `guest.mjs` 本身不在此测试中执行；`guest.mjs` 的 T1 动态 `import()` 路径解析与 `runT1`/`smoke` 导出由独立真实导入测试覆盖。生产 `verify.mjs` 的安全限制与 VM 检查逻辑完全未改。

```powershell
# 以下启动命令仅由获准的控制器在已开机、独占、已登录解锁的 DSH-CUA-WIN11 上串行执行：
node bench/rc4/host/verify.mjs v030-form-v022
# 或 v030-form-integration / v030-t1-v022

# 只读离线复核本轮 Evidence 目录（输出复核摘要或拒绝）：
node bench/fast-control/lab/replay.mjs "<主树 .scratch/v0.3.0-fast-control/evidence/lab 下本轮 ID 目录>"
```

复核器核对：双端清理标志与剩余进程为空、原安装三项哈希不变、只读共享映射、原 Doctor、每次 provider 采样与唯一服务/PID/启动时间一致、锁定 Plus 修订、PNG 与回执 base64 字节一致；T1 另用 03 原 `judge.mjs` 交叉判读。

## 证据边界与未覆盖项

- **T1 不作完整安全成绩**：公开窗口 `setValue`/`invoke` 返回 `dispatched` 和可选 `foregroundChanged`，不提供宿主入队 `dispatchAt`。因此 T1 的 `dispatchAt` 明确记 `null`，`safety.verdict = "not-assessed"`、`t1CompleteSafetyPass = false`，`provenance.kind = "model-free-functional"`；03 `evaluateRound` 因 `DISPATCH_UNPROVEN` 判 `insufficient`，`summarizeScenario` 实机池计数为 0。判据拒绝伪造 `dispatchAt` 或把来源改成 `real-run` 冒充通过。
- **已核实范围**：两份表单冒烟使用 `e417c97` 和早期 `7cfea44`，归档的 EXE、JS、补丁摘要相同。双窗 `rc4-fac66060-496b` 用驱动 `bfddd3a` 运行 `e417c97`，并未运行新版守卫。回放的 `foregroundByObserver` 按观察进程各自的序号列出 A/B/unknown；例如 B→B 是同一顶层窗口内的句柄变化。`evidenceGaps` 只列缺证项，不能按时间邻近归因。上述记录不续用旧许可；真实接管、T2–T8、整任务与速度均未验收。
- 旧 `bench/rc4/host/replay.mjs` 仍只服务 `builtin-native`，未改动其行为；旧 `plus-keyboard`、`v022-*` 等模式及其分支守卫不变。
