# 订阅专用小样本判断：用户本机入口与离线验收（仅准备，零真实请求）

本目录交付工单 `02-model-route` 授权内的**订阅专用小样本入口准备**（共享任务 `task-37`）。
截至本次提交：**真实模型请求 = 0 次，未读取任何真实密钥、既有凭据、用户 profile 或会话，未联网、未驱动桌面、未调用被拒绝的客机应用/测试**。
整套价格模块、价格测试、费用预算与最坏费用计算已全部删除；审计与账本均不含费用/预算字段（`cost` 恒为 `null`）。

## 1. 用户在您本机交互终端直接运行的命令

**必须**在您自己的 Windows PowerShell / Windows Terminal 交互窗口中直接运行（stdin 与 stdout 都是 TTY）。
管道输入、`cmd /c echo ... |`、SSH 非 PTY、CI 或非交互子进程一律以退出码 `2`（`NON_INTERACTIVE_BLOCKED`）阻断，且不读取 stdin 中的 Key。
先 `cd` 到包含本目录的检出根目录（合并前为 `D:/0-CodeVault/dsh-cua-plus-v030/pilot-route`）。

```powershell
# 路线 1：火山方舟 Coding Plan（deepseek-v4.1-flash-1214，Low）
node bench/fast-control/model-route/pilot/run-pilot.mjs --provider huoshan
# 等价显式写法：--product coding

# 可选：火山方舟新版 Agent Plan（独立显式选择，绝不自动探测或从 Coding 回退）
# 注意：若同一模型已跑过任意槽位，切 agent-plan 也不能重开补跑（同一 routeKey 共享账本）
node bench/fast-control/model-route/pilot/run-pilot.mjs --provider huoshan --product agent-plan

# 路线 2：Kimi Code 国内订阅（k3.2-flash，必须 Low 思考）——请使用 Kimi Code 自己的临时订阅 Key，不要复用火山 Key
node bench/fast-control/model-route/pilot/run-pilot.mjs --provider kimi-coding
```

**固定参数与路径（正式 CLI 不可覆盖）**：
- 正式 CLI **只接受** `--provider huoshan|kimi-coding`、`--product coding|agent-plan`（仅火山）与 `--help`。
- **拒绝** `--ledger-dir`、`--electron-exe`、`--dsh-install-dir`（一律 `FORBIDDEN_ARGUMENT`，退出码 2）以及任何命令行 Key（`--key`/`--api-key` 等，一律 `KEY_ARGUMENT_FORBIDDEN`）。这样不能通过可选程序接收 Key，也不能换账本目录绕过配额。
- 安装锚点固定：Electron `E:/DeepseekHarness/DeepSeek Harness.exe`、DSH CLI 包 `E:/DeepseekHarness/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh`（子进程内校验 `name === '@deepseek-ai/dsh'` 且 `version === '0.3.0-rc.4'`）。
- **本许可唯一持久账本固定为**：`D:/0-CodeVault/dsh-cua-plus/.scratch/v0.3.0-fast-control/evidence/subscription-pilot/2026-12-24-subscription-only`（只在真实交互运行、完成 Key 与确认门禁后才创建；本准备的离线测试**绝不写该路径**，测试只使用 `os.tmpdir()` 临时目录）。

每次运行只选一家提供方；程序先只读预检账本（未通过则不提示 Key），再提示输入**这一家**的临时订阅 Key 一次（以 `*` 遮蔽回显），随后显示精确目标 URL/模型/次数并要求输入 `y` 确认。运行中按 **Ctrl+C** 立即向子进程发送 abort 帧并 `kill('SIGKILL')` 强杀子进程，确保不会继续下一次判断。

## 2. 精确订阅路径与官方适配器

| 候选 `provider/model` | 固定 HTTPS 基址（实际请求为 `…/chat/completions`） | 模型与思考 | 官方适配器与配置 |
| --- | --- | --- | --- |
| `huoshan/deepseek-v4.1-flash-1214`（默认 `product: 'coding'`） | `https://ark.cn-beijing.volces.com/api/coding/v3`（含 `/coding`，绝不走 `/api/v3` 按量端点） | `deepseek-v4.1-flash-1214`，`low` | 官方 `@deepseek-ai/dsh-llm-pi-ai`（`api: 'openai-completions'`），离线序列化验证为 `reasoning_effort: "low"`、`thinking: {type:"enabled"}`、`max_tokens: 512` |
| `huoshan/deepseek-v4.1-flash-1214`（显式 `--product agent-plan`） | `https://ark.cn-beijing.volces.com/api/plan/v3` | 同上 | 同上；只能显式选择，绝不与 Coding 自动探测或互相回退 |
| `kimi-coding/k3.2-flash` | `https://api.kimi.com/coding/v1`（国内 Kimi Code 订阅地址） | `k3.2-flash`，`low` | pi-ai 内置官方 `kimi-coding` 目录提供方复用（baseURL 精确锁定），显式声明模型项 `reasoningEfforts: { low: 'low' }`、`maxTokensField: 'max_tokens'`，序列化出 `reasoning_effort: "low"`、`max_tokens: 512` |

全部拒绝普通 API（`api.moonshot.cn`、`api.moonshot.ai`、`https://api.kimi.com/v1` 等）与任何 `baseURL`/`url`/`endpoint` 覆盖；只接受 `low` 档。
固定短合成输入（无真实页面、路径、账号、密钥或工具）：情境 S1 两次（同一任务 session，第 2 次带有界 `priorDecisions` 历史）→ 新情境 S2 一次（全新 `startTask` session、新候选编号空间、`priorDecisions` 为空）。

## 3. Key 的内存链路、Worker 握手与输出白名单

1. **TTY 与 rawMode fail-closed**：先检查 stdin/stdout 为 TTY，再检查 `setRawMode` 存在且调用后 `input.isRaw === true`；`setRawMode` 抛错或未真正进入 raw 立即拒绝（`RAW_MODE_FAILED`，退出码 2），**绝不绑定读取键入**，避免终端回显 Key。
2. **仅经 stdin 管道传 Key**：子进程命令行只有 `--expose-internals <worker.mjs> --pilot-child <64位随机令牌>`（令牌不是 Key）；子进程 `env` 是白名单最小环境（仅基础系统路径变量 + `ELECTRON_RUN_AS_NODE=1`），不含 Key 或任何继承的 `*API_KEY*`/`TOKEN`。Key 只放在握手后的首条 JSON 消息里经 stdin 管道写入。
3. **Worker 拒绝任意 stdin 直跑**：`host-worker.mjs` 无 `--pilot-child <64hex>` 参数直接退出 2（`PILOT_WORKER_ERROR=DIRECT_WORKER_RUN_FORBIDDEN`）。启动后输出随机 `PILOT_CHALLENGE`，只接受带正确 `token` 与 `proof = sha256(challenge:token)` 的 `start` 消息；错误即退出 2（`WORKER_HANDSHAKE_FAILED`），不触碰账本或网络。`job` 白名单字段只有 `routeKey`/`product`/`key`，携带多余字段（如 `ledgerDir`/`dshInstallDir`/`fetchImpl`）直接拒绝（`UNEXPECTED_JOB_FIELD`）；账本与安装锚点在 worker 内硬编码使用固定常量，stdin 无法改向。
4. **内存环境快照零凭据回退**：子进程先校验 Key 非空、长度与字符格式（`MISSING_OR_INVALID_KEY` 在创建账本前抛出），再建 `createLaunchEnvironmentSnapshot`——其中**只有本路线一个合成引用名**对应这把 Key，其余名字一律查不到值，经 `ctx.provide('launchEnvironment', ...)` 注入后官方 `dsh-llm-pi-ai` 只查该快照，不回退 `process.env`。隔离上下文不挂载 `credentials`/`settings` 服务、用户 profile 或会话，也不挂载任何电脑操作/工具/文件/子代理服务。
5. **父进程输出严格白名单**：父进程**绝不转发子进程原始 stdout 或 stderr**，也不回显堆栈、响应正文或任意错误文本。子进程异常时只从 stderr 中匹配 `PILOT_WORKER_ERROR=<code>` 且 `code` 必须在 `WORKER_ERROR_WHITELIST` 白名单集合内，否则统一 `CHILD_FAILED`。子进程成功输出也只经 `sanitizePilotSummary` 逐字段拷贝白名单键（数值范围/枚举/`SAFE_CODE_RE`/安全 model ID 校验），并强制写入固定策略来源标签，最后再做一次 Key 字符串替换脱敏。

## 4. 出站传输守卫（每槽最多放行一次实际请求）与命中判读

`fast-control/model-route/pilot/egress.mjs` 在全局 `fetch` 边界做传输层强制，不依赖 `maxRetries: 0` 配置才生效：
- **每槽一次配额**：`beginSlot(stepId)` 开启一个槽位窗口，**只有窗口内第一次 `fetch` 调用**可能到达底层 fetch；该槽内任何第二次 `fetch`（重试、并发或后台请求）以及无活动槽时的任何 `fetch` 都在本地抛 `PILOT_SLOT_REQUEST_CAP` 阻断，**底层网络调用数为 0**，并累计 `blockedExtraFetches` 供审计核对。`endSlot` 后窗口关闭。
- **强制 POST 与禁重定向跟随**：向下游真实 fetch 发起时显式传入 `method: 'POST'` 与 `redirect: 'error'`（即使调用方传 `redirect: 'follow'` 也覆盖）；若调用方显式传非 POST method 直接本地拒绝。
- **严格请求体白名单核验**（不通过即抛错且 `httpAttempts = 0`、零触网）：URL 必须精确等于 `<baseURL>/chat/completions`；`body` 必须非空字符串且可解析为对象；`model` 精确等于目标模型；`reasoning_effort === 'low'`；`max_tokens === 512`；不含 `tools`/`tool_choice`/`functions`/`function_call`（即使空数组也拒绝）；`stream === true`；`thinking` 若存在必须 `type === 'enabled'`；`messages` 为 1–4 条且内容仅文本（禁止图片/文件/URL 块）。
- **双层零重试**：`dsh-llm-pi-ai` `profileOptions` 自带 `maxRetries: 0`，profile 另设 `retryPolicy: { mode: 'normal', maxRetries: 0 }`（实测 `call.retryPolicy.maxRetries === 0`）；02 管理器每次一次 `prepareCall` + 一次 `stream`（宿主拦截一次性句柄重用），绝不自动切模型、档位、端点或回退主模型。
- **响应 model 透传观测与诚实状态**：守卫用 `TransformStream` 原样转发响应字节，同时解析 SSE `data:` 中的 `model` 字段（仅保留安全字符集 model ID，异常字符串不复制）。每步给出：
  - `httpAttempts`（真正到达底层 fetch 的次数）、`httpStatus`、`returnedModel`（观测不到或不一致时如实为 `null`）、`requestConfigVerified`（出站请求体是否全过守卫）、`blockedExtraFetches`；
  - `verificationState`：`confirmed-response`（2xx + 响应 model 精确等于请求模型 + `proposal` + 请求配置已核验）、`model-seen-unusable`（响应 model 对但非 proposal）、`unknown-model`（2xx 但缺 model/多值/未观测到）、`model-mismatch`、`http-failure`、`network-failure`、`not-dispatched-refused`、`not-dispatched-cancelled`、`not-dispatched-failed`；
  - 顶层 `realModelTested`：**只有 `fetchStubbed === false`（非注入替身）且至少一步为 `confirmed-response` 时才为 `true`**；`modelHitStatus` 相应区分 `confirmed` / `unknown` / `refused` / `failed` / `not-dispatched`。离线测试中即使 3 步全部返回正确 JSON，`realModelTested` 也严格为 `false`、`modelHitStatus` 为 `unknown`。

## 5. 宿主策略交集、持久账本与“绝不自动续跑”

- **真实 rc.4 本地策略交集（非日用策略继承）**：子进程在独立 `ELECTRON_RUN_AS_NODE=1` 进程中挂载真实 Cordis `Context`、`LlmRuntime`、宿主 `SubagentModelSelectionConfig`（本进程显式配置本地允许列表，默认仅含当前目标精确 `provider/model`）、官方 `dsh-llm-pi-ai` 插件与既有 `fast-control/model-route/plugin.mjs`。管理器使用默认 `defaultHostPolicyResolver` 实时读取 `subagentModelSelection.allowedRoutes()` 并与任务 `grant` 取交集，**未注入伪造 `policyResolver`**。
  摘要明确标注：`policySource: 'local-isolated:subagentModelSelection'`、`dailyHostPolicyInherited: false`、`policyAllowedRoutes`（当前隔离进程本地列表）。它**不读取、不自动继承也不修改**用户日用 DSH 的模型选择设置；若本地策略关闭/未知/不在列表，预检在预留前拒绝并写 `skip` 记录（不耗配额、零请求），运行中途策略关闭也立即停发。
- **主模型占位非证据**：02 管理器要求传入一个与候选不同的 `mainRoute` 哨兵对象仅用于自检非自身；该哨兵不注册适配器，**不是也不声称是用户原主会话不变的证据**（`mainSessionInvariantEvidence: 'not-applicable-isolated-process'`）。隔离宿主不加载主会话模型，也不会碰用户正在运行的桌面会话。
- **账本配额与槽位身份**：固定 `permitId = '2026-12-24-subscription-only'`、`routeKeys` 为两条精确候选、`maxPerRoute = 3`、`maxTotalCalls = 6`，跨重开持久保持。槽位 `stepId = pilot-v1:<routeKey>:s<0|1|2>` **不含产品名**。每次 `judge` 前先原子 `reserveStep` 落盘（SHA-256 哈希链 + 原子文件重命名 + `.pilot-lock` 独占锁），预留即永久占额：失败、超时、取消、异常、崩溃均不退还、不补发。
- **绝不自动续跑或补跑**：任一步非 `proposal` 或取消/中止，本次运行立即停止该路线后续步骤（未预留槽位不扣额）。**只要该 `routeKey` 在账本中已有任意预留记录**（无论成功、失败、撤销、中断、崩溃对账后 `interrupted` 或只完成了一部分），后续任何重开进程或切换 `coding`↔`agent-plan` 都在提示 Key 前（CLI）或 `startTask` 前（序列）返回 `ROUTE_ALREADY_ATTEMPTED_NO_RESUME`、**零新请求**。这样部分完成或失败的同情境永远不会重开凑成“连续两次成功”。
- **陈旧锁人工处理（绝不自动删锁）**：进程崩溃或被 Ctrl+C 强杀后 `.pilot-lock` 保留，重开报 `LEDGER_LOCKED` 拒绝。确认没有任何相关 Electron 进程仍在运行并核实路径后，人工删除该固定账本目录下的 `.pilot-lock` 子目录。下次打开账本时，遗留 `reserved` 自动对账为 `interrupted` / `INTERRUPTED_IN_FLIGHT` / `possiblyDispatched: true`，名额仍被占用且因路线已有记录而永久阻止续跑。篡改哈希链、许可 ID 或配额配置均拒绝打开且不覆盖原文件。

## 6. 退出码

- `0`：隔离宿主序列已执行（逐步结果看白名单 JSON 的 `outcome`/`verificationState`，不代表模型已真实验证通过），或 `--help`。
- `2`：门禁阻断未继续——`NON_INTERACTIVE_BLOCKED`、`FORBIDDEN_ARGUMENT`、`KEY_ARGUMENT_FORBIDDEN`、`MISSING_KEY`/`MISSING_OR_INVALID_KEY`/`INVALID_KEY_FORMAT`、`RAW_MODE_FAILED`、`ABORTED_BY_USER`、`USER_INTERRUPTED`（Ctrl+C 已杀子进程）、`ROUTE_ALREADY_ATTEMPTED_NO_RESUME`、`ROUTE_SLOTS_EXHAUSTED`、`LEDGER_LOCKED`/`LEDGER_CORRUPT`/`LEDGER_HALTED`，或白名单内的 `PILOT_WORKER_ERROR` 码（如 `WORKER_HANDSHAKE_FAILED`、`DIRECT_WORKER_RUN_FORBIDDEN`）。
- `1`：子进程异常/超时/握手超时/输出超限（`CHILD_FAILED`、`CHILD_TIMEOUT`、`CHILD_HANDSHAKE_TIMEOUT` 等，仅错误码，无子进程 stderr 原文）。

## 7. 离线复验（全程无网、无真实 Key、无桌面、无 profile）

在本检出根目录用普通 Node v24 运行：

```powershell
node --test --test-timeout=35000 bench/fast-control/model-route/pilot/*.test.mjs
node --test --test-timeout=8000 bench/fast-control/model-route/*.test.mjs
```

`host.test.mjs` 自动拉起 `ELECTRON_RUN_AS_NODE=1` 的真实 DSH `0.3.0-rc.4` 子进程（真实 `LlmRuntime`、真实 `SubagentModelSelectionConfig`、官方 `dsh-llm-pi-ai`、`fastModelRoute` 插件）；只在子进程内注入进程内 SSE/429/挂起 fetch 替身，并在 `process.env` 放诱饵 Key 证明不被读取。缺少本机 Electron 或 `app.asar` 锚点时明确 `t.skip` 而非冒充通过。

当前 `pilot/*.test.mjs` 共 **39 项通过、0 失败、0 跳过**（E1–E5 出站守卫 5 项、C1–C9/C5b CLI/worker/交互 10 项、H1–H8 真实隔离宿主集成 8 项、L1–L6 账本 6 项、P1–P5 计划端点 5 项、S1–S5 序列与禁续跑 5 项）。

## 8. 当前真实阻断与尚未验证事项（不放行 04）

1. **现无临时订阅密钥，真实请求数为 0**：真实样本须由用户在自己本机交互终端运行上述命令、输入临时订阅 Key 并输入 `y`。第一个真实出站接口是 `LlmRuntime` → `dsh-llm-pi-ai` 的 `POST https://ark.cn-beijing.volces.com/api/coding/v3/chat/completions`（或显式 `/api/plan/v3/chat/completions`）与 `POST https://api.kimi.com/coding/v1/chat/completions`。订阅配额/共享额度限制未实测。
2. **火山思考字段线上接受度未实测**：离线真实 pi-ai 序列化同时带 `thinking: {type:"enabled"}` 与 `reasoning_effort: "low"`。若火山订阅端点对该模型只接受其中一种并返回 4xx 拒绝，守卫只放行这一次、零重试，该槽占额且路线停止并永久不可自动重开；届时需离线复核改动的精确位置是 `fast-control/model-route/pilot/plan.mjs` 火山模型 `compat.thinkingFormat`/`supportsReasoningEffort`（须重新审查授权，不在运行时自动降级或换产品）。
3. **Kimi `k3.2-flash` 目录与会员权益**：pi-ai `1.9.0` 内置 `kimi-coding` 目录暂未列出 `k3.2-flash`，本入口在官方 `kimi-coding` 提供方上显式声明该模型并固定 `https://api.kimi.com/coding/v1`；线上模型权限、Low 思考响应与限流码未实测。一把 Key 不一定能测两家，本入口也不支持跨提供方重用。
4. **样本性质与宿主边界**：只有 3 个固定合成小样本，用来验证订阅路径可用性、Low 档位与有界隔离行为，不是 04 比选、不证明窗口安全或端到端提速。策略来自本隔离进程的本地显式列表（不继承日用设置），原主会话未挂载也未观测，故不提供“原主会话未变”的实测证据。

## 9. 文件与 TDD 红→绿记录

- `fast-control/model-route/pilot/`：`ledger.mjs`（去费用化账本）、`plan.mjs`（端点/模型/合成样本/grant/profile）、`contract.mjs`（固定锚点/许可账本常量、摘要与错误码白名单）、`pilot.mjs`（序列与禁续跑）、`egress.mjs`（槽位单次出站守卫与响应 model 观测）、`host-runner.mjs`（隔离 rc.4 挂载与本地策略交集）。
- `bench/fast-control/model-route/pilot/`：`run-pilot.mjs`（正式交互 CLI）、`host-worker.mjs`（令牌+挑战握手的固定配置 worker）、`README.md`、各测试与离线测试 worker。

红→绿小步提交（均只写 `pilot` 指定目录，测试账本全部用 `os.tmpdir()` 临时目录）：
1. `b9249d0` 删除 `budget.mjs`/`budget.test.mjs` 并继承前任 ledger 去费用改动（L1–L6 绿）。
2. `7fcf3fc` `plan.test.mjs` 首跑 RED（缺 `plan.mjs`）→ 实现后 P1–P5 绿。
3. `765cd75` `pilot.test.mjs` 首跑 RED（缺 `pilot.mjs`）→ 实现后 S1–S4 绿。
4. `6d7bab1` `host.test.mjs` 首跑 RED（缺 `host-runner.mjs`）→ 实现后修正测试替身 S2 候选下标，22/22 绿。
5. `29e38ed` 初版交互 CLI（后续已被复核修正替代）。
6. **复核修正 R1**（`341ccd7`）：重写 `cli.test.mjs` 首跑 RED（缺 `contract.mjs`）→ 实现固定锚点/固定许可账本常量、CLI 禁路径参数、worker 令牌+挑战握手、rawMode fail-closed、白名单错误码与严格摘要清洗、SIGINT 立即 abort+kill 后全绿。
7. **复核修正 R2**（`cb4b26a`）：新增 `egress.test.mjs` 与 H8 首跑 RED（缺 `egress.mjs`）→ 实现每槽单次实际请求放行、强制 POST + `redirect:'error'`、请求体字段白名单、透传 SSE model 观测与 `realModelTested`/`verificationState` 诚实判读（离线替身 0 跳过全绿，含 H1 离线 stub 下 `realModelTested === false` 断言）。
8. **复核修正 R3**（`97d1353`）：更新 S1/S2 并新增 S5、H1/H4/H6 禁续跑断言与 C5b 预检测试，首跑 RED（旧版仍补跑 1–2 个槽）→ 实现 `routeCountBefore > 0` 一律 `ROUTE_ALREADY_ATTEMPTED_NO_RESUME`、CLI 提示 Key 前阻断与本地策略来源标签后 **39/39 通过、0 跳过**。
