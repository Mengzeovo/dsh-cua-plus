# 订阅专用小样本判断：用户本机入口与离线验收（仅准备，零真实请求）

本目录交付工单 `02-model-route` 授权内的**订阅专用小样本入口准备**（共享任务 `task-37`）。
截至本次提交：**真实模型请求 = 0 次，未读取任何真实密钥、既有凭据、用户 profile 或会话，未联网、未驱动桌面**。
整套价格模块、价格测试、费用预算与最坏费用计算已全部删除；审计与账本均不含费用/预算字段（`cost` 恒为 `null`）。

## 1. 用户在您本机交互终端直接运行的命令

**必须**在您自己的 Windows PowerShell / Windows Terminal 交互窗口中直接运行（stdin 与 stdout 都是 TTY）。
管道输入、`cmd /c echo ... |`、SSH 非 PTY、CI 或非交互子进程一律以退出码 `2`（`NON_INTERACTIVE_BLOCKED`）阻断，且不读取 stdin 中的 Key。
先 `cd` 到包含本目录的检出根目录（合并前为 `D:/0-CodeVault/dsh-cua-plus-v030/pilot-route`）。

```powershell
# 路线 1：火山方舟 Coding Plan（deepseek-v4.1-flash-1214，Low）
# 默认就是 coding，也可显式写 --product coding
node bench/fast-control/model-route/pilot/run-pilot.mjs --provider huoshan --product coding --ledger-dir D:/pilot-ledger-subscription

# 可选：火山方舟新版 Agent Plan（独立显式选择，绝不自动探测或从 Coding 回退）
# 注意：若同一模型在 coding 下已用满 3 个槽位，切换 agent-plan 也不能再发（同一 routeKey 共享配额）
node bench/fast-control/model-route/pilot/run-pilot.mjs --provider huoshan --product agent-plan --ledger-dir D:/pilot-ledger-subscription

# 路线 2：Kimi Code 国内订阅（k3.2-flash，必须 Low 思考）——请使用 Kimi Code 自己的临时订阅 Key，不要复用火山 Key
node bench/fast-control/model-route/pilot/run-pilot.mjs --provider kimi-coding --ledger-dir D:/pilot-ledger-subscription
```

两家请**共用同一个 `--ledger-dir` 绝对路径**（例如 `D:/pilot-ledger-subscription`），这样单一持久账本同时约束每模型 ≤3 次与两模型合计 ≤6 次。
每次运行只选一家提供方；程序只提示输入**这一家**的临时订阅 Key 一次（以 `*` 遮蔽回显，Ctrl+C 可取消），随后显示精确目标 URL/模型/剩余次数并要求输入 `y` 确认；不输入 `y` 或以非交互运行均零请求退出。

可选非密钥路径参数（均有本机默认值，绝不接受命令行 Key）：`--dsh-install-dir`、`--electron-exe`。可用 `node bench/fast-control/model-route/pilot/run-pilot.mjs --help` 查看用法（非交互下也可只看帮助）。

## 2. 精确订阅路径与官方适配器

| 候选 `provider/model` | 固定 HTTPS 端点（实际请求为 `…/chat/completions`） | 模型与思考 | 官方适配器与配置 |
| --- | --- | --- | --- |
| `huoshan/deepseek-v4.1-flash-1214`（`product: 'coding'`，默认） | `https://ark.cn-beijing.volces.com/api/coding/v3`（含 `/coding`，绝不走 `/api/v3` 按量端点） | `deepseek-v4.1-flash-1214`，`reasoningEffort: 'low'` | 官方 `@deepseek-ai/dsh-llm-pi-ai`（`api: 'openai-completions'`），`retryPolicy.maxRetries: 0`，序列化出 `reasoning_effort: "low"`、`thinking: {type:"enabled"}`、`max_tokens: 512` |
| `huoshan/deepseek-v4.1-flash-1214`（显式 `product: 'agent-plan'`） | `https://ark.cn-beijing.volces.com/api/plan/v3` | 同上 | 同上；只能显式选择，绝不与 Coding 互相自动探测或回退 |
| `kimi-coding/k3.2-flash` | `https://api.kimi.com/coding/v1`（国内 Kimi Code 订阅地址） | `k3.2-flash`，`reasoningEffort: 'low'` | pi-ai 内置官方 `kimi-coding` 目录提供方复用（baseURL 精确锁定），显式声明 `k3.2-flash` 模型项 `reasoningEfforts: { low: 'low' }` 与 `maxTokensField: 'max_tokens'`，序列化出 `reasoning_effort: "low"`、`max_tokens: 512` |

全部拒绝普通 API（如 `api.moonshot.cn`、`api.moonshot.ai`、`https://api.kimi.com/v1`）与任何自定义 `baseURL`/`url`/`endpoint` 覆盖；只接受 `low` 档，拒绝 `high`/`medium`/`off`。
每次任务 `grant` 固定：`enabled: true`、`dataDestination` 等于该 `provider`、`reasoningEfforts: ['low']`、`maxInputBytes: 2048`、`maxOutputTokens: 512`、`timeoutMs: 20000`、`maxHistoryTurns: 2`、`maxCalls: 3`、`expiresAtMs` 10 分钟有效。
固定短合成输入（无真实页面、路径、账号、密钥或工具）：情境 S1 两次（同一任务 session，第 2 次带有界 `priorDecisions` 历史）→ 新情境 S2 一次（全新 `startTask` session、新候选编号空间、`priorDecisions` 为空）。

## 3. 临时订阅 Key 的内存传递链与禁回退保证

1. **父进程遮蔽读取**：`run-pilot.mjs` 仅在 TTY 检查通过后弹出遮蔽提示，Key 只保存在父进程局部内存。
2. **仅经 stdin 管道传入子进程**：父进程用 `ELECTRON_RUN_AS_NODE=1` 拉起本机 `E:/DeepseekHarness/DeepSeek Harness.exe`（`--expose-internals`），子进程命令行参数只有 worker 脚本路径；子进程 `env` 是白名单最小环境（仅 `PATH`/`SystemRoot`/`TEMP` 等基础项 + `ELECTRON_RUN_AS_NODE=1`），**不含 Key，也不含任何继承的 `*API_KEY*`/`TOKEN`**。Key 放在一次性 JSON 里写入 `child.stdin` 管道后关闭，**不写环境、命令行、配置、文件或日志**。
3. **隔离的内存环境快照**：子进程读取 stdin 后先校验 Key 非空且为可打印 ASCII 无空白字符，再创建 `createLaunchEnvironmentSnapshot`，其中**只有本路线一个合成引用名**（`PILOT_HUOSHAN_SUBSCRIPTION_KEY` 或 `PILOT_KIMI_CODING_SUBSCRIPTION_KEY`）对应这把 Key，其余名字一律查询不到值。通过 `root.provide('launchEnvironment', snapshot)` 注入后，官方 `dsh-llm-pi-ai` 的 `launchEnvironmentOf(ctx)` 只查该快照，**不会回退到 `process.env`**。
4. **官方 `apiKeyEnv` 解析**：provider profile 的 `apiKeyEnv` 指向该合成引用名，由官方 `dsh-llm-pi-ai` 解析成 `apiKey` 传给 pi-ai，最终仅作为请求 `Authorization: Bearer` 头发出。隔离上下文**没有挂载 `credentials` 服务、`settings` 服务、用户 profile 或会话加载器**，因此不会读凭据库或存储的 OAuth/API 凭据；不挂载任何电脑操作、工具、文件或子代理服务。
5. **子进程出站白名单**：子进程在运行期间包装 `globalThis.fetch`——只允许向本路线精确 `<baseURL>/chat/completions` 发 `POST`，任何其他 URL（含模型列表探测、其他域名、遥测地址）在本地直接抛错，**零网络出站**；请求体若含非空 `tools` 也在本地阻断。
6. **零重试与无回退**：`dsh-llm-pi-ai` 自身 `profileOptions` 固定传 `maxRetries: 0`，profile 另设 `retryPolicy: { mode: 'normal', maxRetries: 0 }`（已验证 `call.retryPolicy.maxRetries === 0`）；02 管理器每次判断一次 `prepareCall` + 一次 `stream`（宿主拒绝重复派发），绝不切模型、档位、端点或主模型。
7. **输出与账本二次脱敏**：账本只存计数、槽位序号、脱敏状态/结果枚举码、token 数、耗时和候选序号，不存 Key、提示词正文或模型原文。父进程在转发子进程 stdout/stderr 或解析 JSON 前，先把出现过的 Key 字符串替换为 `[已脱敏密钥]` 并遮蔽 `Bearer` 值。

## 4. 宿主策略交集、持久账本与防重放

- **真实 rc.4 策略交集**：子进程从只读安装锚点 `E:/DeepseekHarness/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh`（校验 `0.3.0-rc.4`）挂载真实 Cordis `Context`、`LlmRuntime`、宿主 `SubagentModelSelectionConfig`（默认仅放行当前目标精确 `provider/model`）、官方 `dsh-llm-pi-ai` 插件与既有 `fast-control/model-route/plugin.mjs`（服务 `fastModelRoute`）。
  管理器使用默认 `defaultHostPolicyResolver` 实时读取 `subagentModelSelection.allowedRoutes()`，与任务 `grant` 取交集；未注入任何伪造 `policyResolver`。策略在每槽预留前、判断前、`prepareCall` 后及流结束前均会检查；策略关闭/未知/不允许时在预留前拦截（只写持久 `skip` 记录，**不消耗配额**，零请求）。
- **账本配额**：`permitId = '2026-12-24-subscription-only'`，固定 `routeKeys` 为两条候选路线，`maxPerRoute = 3`、`maxTotalCalls = 6`，跨重开持久保持。
- **槽位身份与防重放**：槽位 `stepId = pilot-v1:<routeKey>:s<0|1|2>` **不含产品名**。每次 `judge` 前先原子 `reserveStep` 落盘（哈希链 + 临时文件原子重命名 + `.pilot-lock` 独占锁），随后立即调用 `judge` 并 `settleStep`。一旦预留即永久占用名额：失败、超时、取消、异常、崩溃均**不退还、不补发**。
- **何时停止后续槽位**：任一步结果不是 `proposal`（如 `failed`/`timeout`/`refused`/`invalid-output`）或发生取消/中止时，本次运行立即停止该路线后续步骤；尚未预留的槽位不扣配额，留待用户决定是否另行手动运行（重跑时只会跳过已记录槽位、尝试未记录槽位，仍受每路 3 / 合计 6 与 `REPLAY_REJECTED` 硬约束）。
- **陈旧锁人工处理（绝不自动删锁）**：进程崩溃或超时强杀后 `.pilot-lock` 保留，重开报 `LEDGER_LOCKED` 拒绝。先确认没有任何 pilot / Electron 子进程仍在运行并核实账本目录路径，再人工删除 `<ledgerDir>/.pilot-lock` 目录：
  ```powershell
  Remove-Item -LiteralPath 'D:\pilot-ledger-subscription\.pilot-lock' -Recurse
  ```
  下次打开账本时，上次遗留的 `reserved` 记录会自动对账为 `state: 'interrupted'`、`code: 'INTERRUPTED_IN_FLIGHT'`、`possiblyDispatched: true`，**该槽名额仍然被占用、永不重发**。篡改 `ledger.json` 或哈希链断裂、许可 ID/配额配置不一致均拒绝打开且不覆盖原文件。

## 5. 退出码与脱敏结果

- `0`：已执行隔离宿主序列（逐步 `outcome`/`code` 需看输出 JSON；单步模型/网络失败在序列摘要里体现，不伪装成模型通过），或 `--help`。
- `2`：门禁阻断、**未发起请求**——`NON_INTERACTIVE_BLOCKED`（非交互）、`KEY_ARGUMENT_FORBIDDEN`（试图在命令行传 Key）、`MISSING_KEY` / `MISSING_OR_INVALID_KEY`（无 Key/空 Key/格式非法）、`ABORTED_BY_USER`（未输入 `y`）、`ROUTE_SLOTS_EXHAUSTED`（该模型槽位已用完，在提示 Key 前阻断）、`LEDGER_LOCKED`/`LEDGER_CORRUPT` 等账本预检失败，或宿主 worker 在出网前拒绝（`PILOT_WORKER_ERROR=<code>`）。
- `1`：隔离宿主或子进程运行异常/超时（`CHILD_FAILED`、`CHILD_TIMEOUT`、`PILOT_WORKER_ERROR=<code>` 等；stderr 已经父进程脱敏）。

输出 JSON 摘要包含：每步 `slotIndex`、`outcome`、`code`、`durationMs`、`usage`（token 数）、`proposalKind`/`candidateIndex`、`matchesExpected`、`httpAttempts`（该次判断底层实际到达 fetch 的次数）、`possiblyDispatched`，以及路线累计已用名额 `routeCountAfter`、合计 `totalAdmittedAfter`、子进程 `httpAttemptsTotal`、`expectedChatUrl` 与 `fetchStubbed`（真实运行为 `false`）。不含 Key、Authorization 头、提示词正文、模型原始文本或错误正文。

## 6. 离线复验（全程无网、无真实 Key、无桌面、无 profile）

在本检出根目录用普通 Node v24 运行：

```powershell
node --test --test-timeout=35000 bench/fast-control/model-route/pilot/*.test.mjs
# 同时复验 02 管理器既有回归（不联网、不挂载真实模型）：
node --test --test-timeout=8000 bench/fast-control/model-route/*.test.mjs
```

`host.test.mjs` 会自动拉起 `ELECTRON_RUN_AS_NODE=1` 的真实 DSH `0.3.0-rc.4` 子进程，挂载真实 `LlmRuntime`、真实 `SubagentModelSelectionConfig`、官方 `dsh-llm-pi-ai` 与 `fastModelRoute` 插件；仅在子进程内把 `globalThis.fetch` 换成进程内合成 SSE/HTTP 429/挂起响应替身，并在 `process.env` 放入诱饵环境 Key 以证明它们不会被读取。若机器缺少本机 Electron 或 `app.asar` 锚点，该套件明确 `t.skip` 而非静默冒充通过。

本次实测结果：**`pilot/*.test.mjs` 共 29 项通过、0 失败、0 跳过**（P1–P5 计划与端点 5 项、L1–L6 账本 6 项、S1–S4 序列单测 4 项、H1–H7 隔离真实宿主集成 7 项、C1–C7 CLI/worker 门禁 7 项）。

## 7. 当前真实阻断与尚未验证事项（不放行 04）

1. **现无临时订阅密钥，真实调用被门禁阻断在接口之外**：真实样本必须等用户在自己本机交互终端运行上述命令、输入该提供方的临时订阅 Key 并输入 `y`。第一个真实出站接口是官方 `LlmRuntime` → `dsh-llm-pi-ai` 发出的 `POST https://ark.cn-beijing.volces.com/api/coding/v3/chat/completions`（或显式 Agent Plan `/api/plan/v3/chat/completions`）与 `POST https://api.kimi.com/coding/v1/chat/completions`。本次准备未发任何真实请求，订阅配额消耗/会员共享额度限制均未实测。
2. **火山参数线上接受度未实测**：离线已在真实 pi-ai 序列化层验证 Coding Plan URL 含 `/api/coding/v3` 且同时携带 `thinking: {type:"enabled"}` 与 `reasoning_effort: "low"`。`deepseek-v4.1-flash-1214` 在火山 Coding Plan / Agent Plan 订阅端点上是否同时接受这两个思考字段，需用户首次真实调用确认；若端点返回 4xx 参数拒绝，本次按零重试失败并消耗该槽名额，**绝不自动改参或换端点**。届时需离线复核的精确位置是 `fast-control/model-route/pilot/plan.mjs` 中火山模型 `compat.thinkingFormat` / `supportsReasoningEffort` 配置（改参须重新审查授权，不在运行时自动降级）。
3. **Kimi `k3.2-flash` 目录与会员权益**：pi-ai `1.9.0` 内置 `kimi-coding` 目录尚未列出 `k3.2-flash`（有 `k3`、`k3.1-pro` 等），本入口在官方 `kimi-coding` 提供方上显式声明该模型且 `baseURL` 固定为 `https://api.kimi.com/coding/v1`。线上该模型对订阅 Key 的开放权限、思考档位响应与限流码未实测；若用户只有一家的 Key，只能测对应一家，不能跨提供方借用或代跑。
4. **这不是主会话实时宿主内调用**：按安全边界，本入口在独立本地 `ELECTRON_RUN_AS_NODE` 子进程内挂载隔离 rc.4 官方服务与真实策略服务，不接入用户正在运行的桌面会话、不启动 GUI、不读日用配置。宿主设置层面若把 `subagentModelSelection` 视为仅子代理委派许可，这里在隔离宿主内以显式 `enabled: true` + 精确候选 `allowedModels` 挂载该真实策略服务来验证策略交集，不代表用户日用桌面设置已被修改或 04 比选已获准。
5. **样本性质与判读**：只有 3 个固定合成小样本（S1 两连判 + S2 新任务一次），用来验证订阅路径可用性、Low 档位与有界隔离行为，**不是 04 比选、不证明窗口安全或端到端提速**。模型若返回 `stop`/`handoff`/非预期候选，原样按真实结果记录；账本 `possiblyDispatched` 依据底层 fetch 是否实际被调用（`httpAttempts > 0`）或崩溃时对在途槽位的保守标记得出。

## 8. 文件与 TDD 红→绿记录

| 文件 | 作用 |
| --- | --- |
| `fast-control/model-route/pilot/ledger.mjs` | 去费用化的持久账本（哈希链、原子写、独占锁、崩溃对账、槽位预留与结算、skip 记录） |
| `fast-control/model-route/pilot/plan.mjs` | 两条精确订阅路线/产品端点/档位/固定合成输入/grant 与 PiAi profile 定义；拒绝端点覆盖 |
| `fast-control/model-route/pilot/pilot.mjs` | 槽位预留驱动的 S1×2（同 session）→ S2×1（新 session）序列编排；异常占名额不补发 |
| `fast-control/model-route/pilot/host-runner.mjs` | 隔离 rc.4 Cordis 官方服务挂载、内存环境快照、出站 fetch 白名单与实时策略预检交集 |
| `bench/fast-control/model-route/pilot/run-pilot.mjs` | 用户本机交互终端 CLI：参数/非交互/满额预检、遮蔽读 Key、确认、最小子进程环境与二次脱敏 |
| `bench/fast-control/model-route/pilot/host-worker.mjs` | 子进程入口：从 stdin 管道读一次性任务 JSON 并调用 `runIsolatedPilotHost`（真实 fetch） |
| `bench/fast-control/model-route/pilot/{plan,ledger,pilot,host,cli}.test.mjs`、`offline-host-worker.mjs` | 无网离线测试（单测 + 真实隔离 rc.4 + 离线 fetch 替身 + 非交互真实进程测试） |

按纵向切片先红后绿、分小步提交（均只写 `pilot` 指定范围）：
- **S0 去费用化**（`b9249d0`）：继承前任两个 ledger 去预算改动，删除 `budget.mjs` 与 `budget.test.mjs`；账本测试 L1–L6 6/6 通过。
- **S1 订阅路线与端点计划**：新增 `plan.test.mjs` 首跑 RED（`ERR_MODULE_NOT_FOUND: plan.mjs`），实现 `plan.mjs` 后 P1–P5 通过（提交 `7fcf3fc`）。
- **S2 槽位预留序列**：新增 `pilot.test.mjs` 首跑 RED（`ERR_MODULE_NOT_FOUND: pilot.mjs`），实现 `pilot.mjs` 后 S1–S4 通过（提交 `765cd75`）。
- **S3 真实隔离 rc.4 与官方适配器**：新增 `host.test.mjs` 与离线宿主测试 worker，首跑 RED（`ERR_MODULE_NOT_FOUND: host-runner.mjs`）；实现 `host-runner.mjs` 后 6/7 通过，剩余 H3 为测试替身恒选第 0 个候选导致与预期序号不符，修正测试替身对 S2 选择第 2 个候选后 22/22 全过（提交 `6d7bab1`），并同时验证了线上真实序列化参数与诱饵环境 Key 隔离。
- **S4 用户交互 CLI 与 worker**：新增 `cli.test.mjs` 首跑 RED（`ERR_MODULE_NOT_FOUND: run-pilot.mjs`）；实现后 6/7 通过，C6 抓到父进程在零化局部 Key 后未保留脱敏引用导致子输出模拟泄露未被过滤——改为在子进程关闭前用闭包引用统一清洗输出并随即清空缓冲，最终全部 **29/29** 通过、0 跳过（提交 `29e38ed`）。
