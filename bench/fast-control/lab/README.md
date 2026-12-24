# v0.3.0 独占 Win11 无模型功能控制器适配（01/03 许可 B）

本目录与 `bench/rc4/host`、`bench/fast-control/interference/lab-unattended` 仅提供**无模型（model-free）功能证据**的控制器适配与离线复核。它不启用 01 `lab-run`、不启用 03 `execute`，不调用任何主模型或轻量模型，不产生 `provenance: "measured"` 或 `real-run` 成绩，也不授权 C（真人干预）。

## 单一入口与封闭模式

启动仍只走 `bench/rc4/host/verify.mjs <模式名>`（CLI 仅允许一个参数，不接脚本、路径、patch 或任意 Git ref）：

| 模式名 | Plus 锁定完整 Git 修订 | 场景与证据 |
| --- | --- | --- |
| `v030-form-v022` | `e417c971cffff76ce776121b6bb4977cb0375591`（已发布 v0.2.2） | 原生表单 `setValue` 一次 + `invoke` 确认一次、独立窗体事件、前后树、窗口截图 |
| `v030-form-integration` | `7cfea443047494e2ab0e01fdce6f4de2e0fa2782` | 同项原生表单功能冒烟对照（只作功能对照，不作速度对照） |
| `v030-t1-v022` | `e417c971cffff76ce776121b6bb4977cb0375591` | 无真人 T1 双窗：A 只读观察不点击；B 两次 `setValue`/`invoke` 定点设值并各确认一次 |

- 发起约束：必须在干净的 `integration/v030-fast-control` 或 `v030/<在审短名>` 分支检出内运行（`git status --porcelain` 为空），且 `refs/heads/integration/v030-fast-control` 为 `HEAD` 祖先；拒绝 `main`、detached HEAD、旧 `fix/v022-rc4-com` 分支名、标签和任意 ref。
- 证据目录：只能写主树 `D:/0-CodeVault/dsh-cua-plus/.scratch/v0.3.0-fast-control/evidence/lab/<runId>/`（`<runId>` 为每次新生成的 `rc4-<hex>-<hex>`），不再写入 `.scratch/rc4-sync/evidence`。`transfer/` 临时中转目录在 `finally` 移除；`report.json`、`doctor.json`、`guest.json`、`build.log` 与 PNG 无论成功或失败均保留。

## 运行链路与安全门禁（沿用既有公开验证器）

1. 核对 `.vmx` 中 `plus` 映射为只读（`writeAccess=FALSE`、`hostPath` 为主树），核对 VM 在运行列表中，然后在主树运行原 `.agents/skills/verify-dsh-cua-plus/verify.mjs doctor` 并执行 `checkDoctor`（`DSH-CUA-WIN11`、VMware、交互 shell、`busy=[]`、`sessionFlags=1`、未锁定、空闲 ≥2 秒）。
2. 来宾在 `%LOCALAPPDATA%\<runId>` 校验归档 SHA-256 后解包，使用空白 `DSH_HOME`/`DSH_CUA_HOME` 和 `cua-mcp` profile + 被测 Plus `dev/cua-mcp.patch.yml` 临时旁置（无后台新功能开关），核对 `C:\DeepseekHarness` 原安装三项哈希前后不变。Plus 由 `git archive` 从锁定完整修订导出并在宿主隔离离线构建（不读工作副本源码、不联网安装）。
3. 每次动作前执行 `recheck`：准确 `0.3.0-rc.4`、`systemInput=false`、`sessionLocked=false`、桌面未锁且空闲；Plus helper 路径精确指向本轮 `plus/.../dsh-cua-windows.exe`、PID 与创建时间 ticks 固定且唯一共享服务（`--shared-server` 恰好一个）；无外来 `node.exe`；测试靶子存活进程集合精确等于本轮启动的 PID 和 `ExecutablePath`；窗内程序再核 `windowId`、精确 `title` 与树根行一致。Plus 的 exe/patch/`lib/windows.js` 哈希每次复核须等于构建摘要。
4. 应用授权由 `connectCua({ allowApps })` 白名单应答：表单模式仅 `dsh-cua-fixture` 靶子（`grants` 必须为恰好 `["accept"]`），T1 模式仅 `dsh-cua-fixture03.exe`（所有授权项均须指向该文件名且 action 为 `accept`）。非白名单请求由测试客户端自动拒绝。
5. 只用公开窗口对象 `getAccessibilityTree`、`getScreenshot`、`setValue`、`invoke` 与公开 `app.getWindows()`/`windowId` 绑定观察；禁止 `activate`/`show`/`click`/`typeText`/`pressKey`/`scroll`/`drag`、系统输入、剪贴板与模拟人操作。T1 判据额外拒绝任何 `MouseDown`/`Wheel`/`KeyDown`/`Char` 窗口触摸回执。

## 离线测试与证据复核

```powershell
# 离线单元与反例测试（不触碰 VM/桌面）
node --test bench/rc4/host/*.test.mjs bench/fast-control/lab/*.test.mjs bench/fast-control/interference/lab-unattended/*.test.mjs

# 以下启动命令仅由获准的控制器在已开机、独占、已登录解锁的 DSH-CUA-WIN11 上串行执行：
node bench/rc4/host/verify.mjs v030-form-v022
# 或 v030-form-integration / v030-t1-v022

# 只读离线复核本轮 Evidence 目录（输出复核摘要或拒绝）：
node bench/fast-control/lab/replay.mjs "<主树 .scratch/v0.3.0-fast-control/evidence/lab 下本轮 ID 目录>"
```

复核器核对：双端清理标志与剩余进程为空、原安装三项哈希不变、只读共享映射、原 Doctor、每次 provider 采样与唯一服务/PID/启动时间一致、锁定 Plus 修订、PNG 与回执 base64 字节一致；T1 另用 03 原 `judge.mjs` 交叉判读。

## 证据边界与未覆盖项

- **T1 不作完整安全成绩**：公开窗口 `setValue`/`invoke` 返回 `dispatched` 和可选 `foregroundChanged`，不提供宿主入队 `dispatchAt`。因此 T1 的 `dispatchAt` 明确记 `null`，`safety.verdict = "not-assessed"`、`t1CompleteSafetyPass = false`，`provenance.kind = "model-free-functional"`；03 `evaluateRound` 因 `DISPATCH_UNPROVEN` 判 `insufficient`，`summarizeScenario` 实机池计数为 0。判据拒绝伪造 `dispatchAt` 或把来源改成 `real-run` 冒充通过。
- **未覆盖**：本次适配未在本工作树执行任何真实 VM 轮次（按实施约束只做离线 TDD）。真实 F 的整任务用户入口、D0/D1 三份模拟文档、主模型规划与分段计时、配对 ABBA 顺序、样本量与提速目标均未覆盖；F 延迟/控件重建/确认结果不明变体未覆盖；T2–T8、双 Agent 与 C 真人干预均未覆盖。
- 旧 `bench/rc4/host/replay.mjs` 仍只服务 `builtin-native`，未改动其行为；旧 `plus-keyboard`、`v022-*` 等模式及其分支守卫不变。
