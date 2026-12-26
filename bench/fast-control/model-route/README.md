# 02 任务内受限模型路线：实现、隔离宿主证据与复验

本目录交付 v0.3.0 工单 `02-model-route` 的已授权实施部分：无桌面权限的受限模型判断入口，在隔离的真实 DSH `0.3.0-rc.4` Host 中实际加载插件与 `LlmRuntime` 验证。
Windows 提供方按需接入宿主判断服务，不注册模型可见工具。启动不调用模型，不读取凭据，不改变主会话选模。

## v0.3.1 宿主专用订阅入口（取代下方旧版 Windows 手工 grant 说明）

当前 `installTaskModelRoute(ctx)` 只挂内部管理器；缺少宿主 `cuaSubscription` 时 `authorizeTask()` 返回 `SUBSCRIPTION_UNAVAILABLE`。目录可见、宿主白名单、工具自报 grant、主模型选路或平台订阅登录均不足以证明订阅专用。只有未绑定的离线契约测试才允许自建 grant。

在独立、已授权且无桌面能力的 rc.4 宿主，先挂真实 `LlmRuntime`、注册 Agent 和 `subagentModelSelection` 策略。独立宿主负责配置如下端口，**不得在日用宿主上替换已有提供方**：

```js
import { createLockedSubscription } from '../../../fast-control/model-route/subscription.mjs'
import { LlmAdapter, attributionHeaders } from '@deepseek-ai/dsh-llm'
const port = createLockedSubscription({ llm: root.llm, LlmAdapter, attributionHeaders, route, transport, approvalFor })
const release = root.provide('cuaSubscription', port)
// ... 独立试验或经准入的任务；停止时 release(); port.close()。
```

- `route` 只能为 `huoshan/deepseek-v4.1-flash-1214` 或 `kimi-coding/k3.2-flash` 对应的 `{ provider, model }`，仅 `low`。每个端口绑定一个独占适配器；占用时注册失败，不能换默认路线。
- `transport` 是隔离宿主提供的可信单次传输能力，非工具配置。必须给出 `endpoint`（见 `endpointFor(route)`）、`billing: "subscription-only"`、`credential: "isolated-temporary"`、`fallback: false`、`retries: 0` 和 `post(url, init) → Promise<Response>`。由宿主在该边界保证已获准的临时订阅凭据、拒绝一切环境和超额回退、原样传递 abort 和禁重定向、限制请求总数、执行单次 POST，并核对独立收件记录。插件不读取凭据，不提供默认 fetch，不修改全局网络环境。**标志是宿主承诺，不是外部服务的订阅凭证或计费证据**；不具备此能力时请勿注入。
- `approvalFor({ agent, taskId, route, purpose })` 同步取该 Agent、该任务、该用途的人审许可；缺失返回 `undefined`。必须是作用域内稳定、可撤回的 `{ approved: true, permissionId, expiresAtMs, route, endpoint, reasoningEffort: "low", purpose }`，另加对应前置证据：`pilot` 需 `pilotApproved: true`，`bakeoff` 需 `verified02: true`，`execute` 需 `admitted04: true`。不得由 Agent 或工具设置审批结果。每个权限 ID 在同一服务实例只签发一次；跨实例、重启、配额和批准顺序由受信宿主统一管理。
- `runIsolatedPilot({ host, agent, signal, route })`（本目录 `pilot.mjs`）只跑预登记单路线合成 S1 连续两判、S2 新任务一判。授权方必须确认两路线顺序、合计 ≤6、每路线 ≤3 与一次性额度，不得自动续跑或换线。工单 04 请见 [独立比选](../bakeoff/README.md)。
- 07：先 `const approval = service.authorizeTask({ taskId, agent, signal, route })`，仅在 `approval.ok` 时传原始 `approval.grant` 和相同的 `taskId, agent, signal` 给 `startTask`。单任务最多两判；只交出脱敏候选，收到 `choose` 后和每次实际写入前同步检查 `session.isAuthorized()`，仍必须独立复核桌面授权和现场。终态 `session.close()`。撤权、授权到期、关闭、无效、超时、交回和停止均不能继续。
- `session.audit()` 逐判记录 `firstTextMs`（非空可见文字）、`durationMs`（至校验完或失败）、输入输出 token（未知为 null）、`dedicatedRequests`（进入专用传输的次数，不是流片数量，更非远端收费确认）。`session.status().dedicatedRequests` 为本任务已结算判断之和。

### 当前 DSH 的受管认证试验（02，独立于安装包）

`managed-pilot-worker.mjs` 是单次实验宿主，**不是**日用插件入口，也不向工具注册。仅复用于原始证据审查；本轮两个发送许可已经终止。不要删除计数标记、接续未用次数或直接在桌面进程执行。后续试验需重新审批并重新预登记。

- 在本机 rc.4 的 Electron 纯 Node 子进程加载 Cordis、受管凭据服务、模型白名单、LlmRuntime 与 pi-ai；不加载计划模型、工具、重试服务或用户会话。关闭凭据监听，清空继承变量，仅传安装、配置及系统目录。禁止写入 DSH 配置目录；只有一次性派发标记允许落盘。
- 仅接受 `describe` 指示来源为受管文件的具名凭据，由 DSH 完成认证；不读取认证值。外部确认的超额关闭状态不是从网络回执推断的。配置片段行号及协议按本次预检冻结，不是通用的配置加载器。
- `check` 只核实配置；`dry` 拦截全部 SDK 发送并返回固定合成流，顶层 `requests` 为 0，内部模拟调用数不可当作实际请求。自动化测试 `node --test bench/fast-control/model-route/managed-pilot.test.mjs` 不需要个人配置，也不会触网。
- 真实通道只允许预登记的两判＋一判。火山使用 Agent Plan 的 Messages 协议，当前 SDK 将 Low 与 256 的请求选项转换成含推理上限 1280 的总上限 2304；Kimi 使用 Coding 的 Chat Completions 协议，Low 与 256 原样传递。逐字段比对原始请求，禁止重定向，不重组认证头，不记录响应正文。HTTP 成功不等于模型核对成功。
- 只对 `pilot` 额外允许火山的精确 Agent Plan 地址并整轮绑定；不改变 `execute` 或 `bakeoff` 的入围要求。真实试验不使用早期专用 Chat Completions 工厂，不能用模拟结果或本轮小样本宣称 04 或 07 通过。

常规宿主回归仍使用进程内模拟 POST/SSE，不是远程模型验证。下方保留 v0.3.0 离线接缝的兼容性说明。

## 1. 文件与运行入口

| 路径 | 作用 |
| --- | --- |
| `fast-control/model-route/index.mjs` | 核心纯 JS 模块 `createModelRouteManager(host, options)` 与 `defaultHostPolicyResolver(host)`；零外部依赖、零 Node 文件/进程/网络导入 |
| `fast-control/model-route/plugin.mjs` | `installTaskModelRoute` 只在宿主提供 `agents`、`llm`、`subagentModelSelection` 时注册内部服务；服务卸载即关闭任务。 |
| `bench/fast-control/model-route/model-route.test.mjs` | 公开接缝单元/契约测试（普通 Node 直接运行） |
| `bench/fast-control/model-route/isolated-host-worker.mjs` | 在 `ELECTRON_RUN_AS_NODE=1` 纯 Node 子进程中挂载真实 `Context`、`LlmRuntime`、`SubagentModelSelectionConfig`、宿主 `llm/stream` waterfall、本地离线 `LlmAdapter` 与上述插件，执行端到端断言并输出 `T02_EVIDENCE=` JSON |
| `bench/fast-control/model-route/host-integration.test.mjs` | 从普通 Node 启动隔离 Electron-as-Node 子进程跑真实 Host 套件，并验证试用入口两种模式 |
| `bench/fast-control/model-route/trial.mjs` | 最小无权限试用 CLI：默认纯离线契约模式；`--host` 跑真实隔离 Host |

## 2. 预确认公开接缝（TDD 只在此测试，不扩大）

按规格 `Testing Decisions A` 的 **无动作判断** 层与工单 02 用户可见结果：
- 插件内部：`fastModelRoute.startTask({ taskId, agent, signal, grant })` 由可信任务调用方传入注册中的 Agent、本任务取消信号及用户明确授权（含 `permissionId` 和 `permissionSource: "user-explicit-task-optin"`）。主模型取自 `agent.model.current()`，不接受调用方替代。`session.judge(input)` 只返回建议；任务结束须 `session.close()`。仅隔离测试直接传 `mainRoute`。
- 外部边界观测点：模型提供方适配器边界实际收到的 prompt 派发次数与请求内容（`promptRequests` / `promptDispatches`），以及主会话模型路线与主模型适配器调用计数。
- 测试不绑定内部私有函数、提示词全文或定时器内部结构；`grant` 与 `input` 形状见下文。

### 任务输入契约摘要

- `grant`（必须显式给出，默认拒绝）：
  - `enabled: true`（缺省/false 一律拒 `FAST_ROUTE_DISABLED`）；
  - `route: { provider, model }`：非主模型的精确路线（插件从不自动改写或回落到 `mainRoute`）。必须与 `mainRoute` 的 `provider/model` 不同：相同拒 `NON_MAIN_ROUTE_REQUIRED`；`mainRoute` 缺失或缺非空 `provider`/`model` 基准信息时拒 `MAIN_ROUTE_UNKNOWN`（在 `startTask` 冻结主路线快照，调用方后续改写原对象无效）；
  - `dataDestination`：必须等于 `route.provider`（精确绑定该 provider 路由身份作为获准数据去向，否则拒 `DESTINATION_NOT_ALLOWED`）；
  - `permissionSource`：安全标识符格式的许可来源（`^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$`，如 `'user-explicit-task-optin'`）；含空格、路径或任意敏感文本的值直接拒 `INVALID_GRANT` 且审计中记为 `null`；
  - `reasoningEffort` 与 `reasoningEfforts`：指定档位必须在任务许可档位列表内（否则 `EFFORT_NOT_ALLOWED`），且仍须通过宿主 `prepareCall` 对模型能力的真实校验（不支持则 `EFFORT_UNSUPPORTED`，绝不改高档位或换模型）；
  - 上限：`maxInputBytes <= 16384`、`maxOutputTokens <= 1024`、`timeoutMs <= 60000`、可选 `maxHistoryTurns <= 4`（默认 2）、可选 `maxCalls`（单任务模型 prompt 派发次数额度，默认 32，上限 1000，超额拒 `CALL_QUOTA_EXCEEDED`）、可选 `expiresAtMs`（过期拒 `GRANT_EXPIRED`）。超出硬上限拒 `INVALID_GRANT`。
  - **冻结快照**：`startTask` 立即深拷贝并冻结 `grant`（含 `route`、`reasoningEfforts`），外部随后篡改原对象或嵌套数组不会改变任务路线、档位、超时或额度。
- `input`：`{ subgoal: string, candidates: [{ role, label, state? }] }`。候选数 1..32（超过拒 `TOO_MANY_CANDIDATES`）。候选只允许 `role/label/state` 三个键；携带 `path`、`fullTree`、`screenshot`、`html`、`url` 或任何未声明字段一律拒 `FORBIDDEN_INPUT_FIELD`，不静默夹带。

## 3. 权限模型：可见、能解析 ≠ 可发送数据

一次 `judge` 只有在**同时**通过以下各层后才向模型适配器发出 prompt，任一层不过即返回 `refused`/`cancelled` 且**模型 prompt 派发增量为 0**：
1. 会话与管理器仍处活动态（未 `close/revoke/cancel`、未超时过期），调用方 `signal` 未中止，无同会话并发判断在途（否则 `JUDGMENT_IN_FLIGHT`）；
2. 任务显式 `grant` 合法且启用；
3. 宿主策略层（默认实时读取 `ctx.get('subagentModelSelection').allowedRoutes()`，与 `dsh-tool-subagent` 同款接口）：
   - 服务未挂载、读取抛错 -> `HOST_POLICY_UNKNOWN`（fail closed）；
   - `allowedRoutes()` 返回 `undefined`（宿主设置关闭） -> `HOST_POLICY_DISABLED`；
   - 精确 `provider/model` 不在名单 -> `ROUTE_NOT_ALLOWED_BY_POLICY`；
   - 自定义 `options.policyResolver` 可接其他宿主许可来源，但每次判断都重新采样；策略读取本身也受任务 `timeoutMs` 融合信号约束（挂起时按 `timeout`/`MODEL_ROUTE_TIMEOUT` 及时返回且零派发）；并在 prepare 完成后、call.stream 前以及流结束解析建议前额外重查策略与过期（在途期间撤权即使模型产完也拒收为 lateResultDiscarded 且不写历史）；
4. 输入字段白名单、不可脱敏拦截与 UTF-8 字节上限；
5. `ctx.llm.prepareCall({ provider, model, reasoningEffort, maxTokens }, signal)`：宿主真实校验适配器注册与推理档位；随后核对 `call.config.provider/model` 与获准路线完全一致（不一致拒 `ROUTE_MISMATCH`），并核对实际生效 `call.config.reasoningEffort` 非空且等于获准档位（缺失或不符拒 `EFFORT_NOT_ALLOWED`）、`call.config.maxTokens` 不超过 `maxOutputTokens`（否则拒 `OUTPUT_QUOTA_EXCEEDED`）；
6. `call.stream({ ...call.config, system, messages, signal })` 进入宿主真实 `llm/stream` waterfall：任何上层策略监听器在调用 `next()` 前抛错都会使流中断，适配器 prompt 零收到（已在真实 Host 测试 `HOST_EGRESS_DENIED` 验证）；
7. 每个判断新建一次 `prepareCall` 句柄且只 `stream` 一次（宿主对重复派发抛 `INVALID_PREPARED_CALL`，已在真实 Host 验证）；**复用的是路线、角色约束与有界上下文，而不是一次性调用对象**；全程不创建子代理、不传 `tools`、不传主会话 `sessionId`。

## 4. 脱敏、有界上下文、结构化输出与取消隔离

- **脱敏与最小化**：只发送子目标、候选角色、标签、状态及本地生成编号；对 `subgoal` 与全部候选字段（含 `role`、`label`、`state`）统一做不可脱敏拦截（PEM 私钥块或 `options.unredactablePatterns` 命中拒 `UNREDACTABLE_CONTENT`）和脱敏；自动脱敏 Windows 盘符、UNC、以及任意 POSIX 绝对路径（含 `/Users`、`/root`、`/opt`、`/mnt`、`/var` 等前缀与非特定前缀，防止非白名单目录漏出）、`http(s)://`/`file://` URL、明文 `password=`/`password:`/`密码：`/`密码是` 形式、`Bearer <token>`、邮箱、`sk-`/`ghp_` 类令牌、URL、≥12 位连续数字。原始字段长度在脱敏前受限（`subgoal <= 2000`、`role <= 64`、`label <= 512`、`state <= 128` 字符），脱敏前的超大字段直接拒 `INPUT_TOO_LARGE`。
- **候选编号与历史隔离**：编号含任务随机标识与判断序号（`t{s}-j{j}-c{i}`），跨任务、跨判断均不同；模型只能回传当前这一次判断集合内的编号（旧编号/他任务编号拒 `CANDIDATE_OUT_OF_RANGE`）。`priorDecisions` 只保存已脱敏截断的子目标和结果摘要（`choose:<index>`/`stop`/`handoff`），长度不超过 `maxHistoryTurns`，绝不回灌模型原文。
- **输出白名单**：要求完整输出为单个严格 JSON 对象：`{"action":"choose","candidateId":"..."}`、`{"action":"stop"}` 或 `{"action":"handoff","reasonCode"?}`（`reasonCode` 限短安全字符）。夹带 `script`/`command` 等额外字段、未知动作、非 JSON、工具调用块或 `tool-calls` finish、`max-tokens` 截断、缺少 finish、非 `stop` 的未知 finish（拒 `INVALID_FINISH_REASON`）、流错误均不产出 `proposal`、不写历史。
- **取消/撤销/超时与迟到隔离**：会话级 `AbortController`、每调用控制器与可选超时定时器经 `AbortSignal.any` 融合，信号原样传给 `prepareCall` 与 `call.stream`。消费循环对 `iterator.next()` 做中止竞速：即使适配器忽略 `abort` 永久挂起，也按时以 `timeout`/`cancelled` 返回并触发非阻塞 `iterator.return()`（不等待排在挂起 `next()` 后面的 `return()` 而卡住调用方）；随后到达或已缓冲的迟到合法 JSON 一律丢弃并记 `lateResultDiscarded: true`，绝不推进上下文或触发下一步。
- **审计与费用**：`audit()` 只含计数、路线、档位、许可来源、去向、字节数、耗时、`usage` token 数、超时与清理状态、是否丢弃迟到结果、会话内串号等元数据；不含子目标、候选文本、原始消息、模型输出或错误消息正文。审计侧 `taskId` 与 `permissionSource` 仅保留安全标识符（否则 `null`），`route.provider/model` 与 `dataDestination` 先经路径/凭据脱敏再限长；`judge` 返回与审计的 `code` 只透传 `^[A-Z][A-Z0-9_]{0,63}$` 枚举码（适配器异常 `err.code` 或 provider `failure.code` 含路径/空格/任意文本时分别回退为 `MODEL_STREAM_REJECTED` / `MODEL_PROVIDER_ERROR`），绝不写入错误消息正文。`cost` 恒为 `null`，表示**费用未知**（不是 0）。
- **专用请求计数口径（流入口 ≠ 底层派发）**：`streamAttempts` 只是进入 `call.stream` 的尝试次数（上层 `llm/stream` waterfall 拒绝时也会 +1，不能当作模型实际收到请求）。`dedicatedRequests` 只来自注入的真实底层适配器接收请求计数器 `options.dedicatedRequestCounter`（`plugin.mjs` 透传给 `createModelRouteManager`）：`judge` 返回值与 `audit` 条目为本次判断窗口内适配器实际接收请求增量，`session.status().dedicatedRequests` 为会话累计增量；未注入计数器、计数器抛错或返回非有限非负整数时一律为 `null`（并标 `dedicatedRequestsObserved: false`），绝不拿流入口次数或估算冒充。`isolated-host-worker.mjs` 注入离线 `LlmAdapter` 的真实 `promptRequests.length`，实测 waterfall 拒绝时 `streamAttempts=1` 而 `dedicatedRequests=0`。
- **试用主模型不变验证**：`trial.mjs` 不再用 `mainRoute.model === 常量` 的恒真表达式，而是给主模型独立适配器计数（`mainAdapterPrepareCalls`、`mainAdapterPromptDispatches`），以主适配器实际 `prepareCall` 与底层 prompt 派发均为 0 且主路线对象未变才判 `mainRouteUnchanged: true`，并输出可观察的 `dedicatedRequests`。

## 5. 复验方法（全程无网、无桌面、不写 profile）

在仓库工作树根目录（示例路径：`C:/Example/dsh-cua-plus`）下执行（Windows PowerShell）：

```powershell
# 1. 全部测试（普通 Node v24；自动拉起 ELECTRON_RUN_AS_NODE 隔离子进程加载真实 DSH 0.3.0-rc.4）
node --test --test-timeout=8000 bench/fast-control/model-route/model-route.test.mjs bench/fast-control/model-route/regression-fixes.test.mjs bench/fast-control/model-route/host-integration.test.mjs

# 2. 最小无权限试用（纯普通 Node，零外部包依赖）
node bench/fast-control/model-route/trial.mjs

# 3. 隔离真实宿主模式试用（加载已安装 DSH 0.3.0-rc.4 与真实宿主策略/瀑布）
node bench/fast-control/model-route/trial.mjs --host
```

- **环境锚点（不写死盘符）**：隔离宿主测试与 `--host` 试用只从运行环境的 `DSH_NODE_EXECUTABLE`（Electron 可执行文件锚点，可用 `DSH_ELECTRON_EXECUTABLE` 显式覆盖）和 `DSH_INSTALL_DIR`（宿主 `@deepseek-ai/dsh` CLI 包目录锚点）读取。锚点缺失或路径不存在时集成测试明确 `t.skip(...)` 说明原因，`trial.mjs --host` 明确拒绝并以退出码 2 报错，绝不退回无关 `node` 或猜测安装路径。
- 子进程均设 `ELECTRON_RUN_AS_NODE=1` 并断言 `process.type === undefined`，不启动 Electron GUI、不初始化 DSH profile、不读凭据；适配器为进程内 `LlmAdapter` 子类，无任何 socket/fetch 出站。

### 本次实测结果

- `node --test --test-timeout=8000 bench/fast-control/model-route/*.test.mjs`（含 `regression-fixes.test.mjs` 与新增 `review-fixes.test.mjs`）：`tests 26 / pass 26 / fail 0`，总耗时约 1s。
- 隔离真实 Host 子进程输出：`dshVersion = "0.3.0-rc.4"`，`nodeVersion = "v24.22.3"`，`electronProcessType` 未定义（纯 Node），`desktopServicesPresent = false`，`mainRoutePromptDispatches = 0`，宿主内部 `checksPassed = 60` 项断言全部通过。
- 宿主版本核对：按 `dsh-doc` 规则读取 `<DSH_INSTALL_DIR>/package.json`，在工作进程内断言 `name === '@deepseek-ai/dsh'` 且 `version === '0.3.0-rc.4'`，并断言 `process.versions.electron` 存在、`process.type` 未定义（确由 Electron `ELECTRON_RUN_AS_NODE` 读取 ASAR 内宿主包，不是无关 Node）。

## 6. 受限路线的能力与边界

1. **隔离宿主与真实路线记录**：已在隔离真实 DSH `0.3.0-rc.4` Host 中挂载插件与 `LlmRuntime` 完成验证，结果和审计同时给出 `permissionSource`、`dataDestination` 与实际命中 `provider/model/reasoningEffort`；专门测试证明目录可见（`isModelInCatalog`）既非授权充分条件、在非授权时也不阻止被显式许可的精确模型路由调用。
2. **关闭/未授权/策略未知/路线失效/档位不符/取消**：全部零 prompt 派发，主模型适配器计数保持 0，关闭后既有电脑操作与主会话模型不变（测试根本不触碰这些服务）。
3. **单任务复用与隔离**：两次判断沿用同一非主路线、不传工具、携带 ≤`maxHistoryTurns` 的短摘要；无子代理启动、一次性 `PreparedLlmCall` 每次新建且只派发一次；新任务候选命名空间与历史完全独立；`plugin.mjs` 只 `inject: ['llm']`，模块不导入文件或进程模块。
4. **脱敏与审计**：合成密钥/路径/邮箱/令牌标记均未出现在模型请求或审计 JSON；超长、超量、私钥/不可脱敏标记均在派发前拒绝。
5. **取消/撤销与超时**：覆盖首次调用前（调用方 signal 与 `cancel()`）、请求在途（合作型与忽略 signal 的非合作型）、两次判断之间（`revoke()` 与宿主 `allowedRoutes` 实时变更）；宿主侧在途超时（非合作挂起）也在真实 `LlmRuntime` 下验证；记录超时与迭代器清理。
6. **宿主调用边界**：
   - 隔离测试使用无网替身。真实请求只能复用 DSH 已授权的模型与订阅；不能确认许可或订阅路径时不发请求。插件不接管凭据、计费或供应商配置。
   - **宿主策略服务语义边界**：当前默认把宿主 `subagentModelSelection`（“子代理模型选择”设置）作为宿主显式许可来源并与任务 `grant` 取交集——这是保守 fail-closed 选择（该开关默认关闭时非主模型直连判断也会被拒绝）。若负责人希望“任务内直连辅助判断”独立于子代理委派开关授权，需要确认另一个明确的宿主设置来源/许可端口，再调整 `policyResolver`，不擅自绕过。
   - **数据去向粒度**：宿主公开 `LlmProviderInfo` 不含 `baseURL`，本实现把数据去向精确绑定到获准 `provider` 路由 ID（凭据与实际端点由宿主适配器内部持有）。若需 URL/域名级外发白名单，需宿主暴露已解析端点来源，或由 `llm/stream` 上层策略插件核验。
   - **宿主设置对在途外部 HTTP 请求的中止**：两次判断之间及流结束返回建议前都会重读宿主 `allowedRoutes()`（在途策略撤权后即使模型完成也不会交付建议或写入上下文）；在途立即中止传输由 `session.revoke()/cancel()/close()`、调用方 signal 或超时 signal 触发并传入适配器。宿主策略服务本身没有提供“撤销即 abort 在途请求”的事件信号，且远端服务是否即刻停止生成取决于适配器/提供方——本地已证明迟到结果不会进入决策或上下文。
   - **挂载集成**：本交付刻意不改 `cordis.patch.yml` 和根 `package.json` 默认入口。合并后若要在某个隔离组合中加载，须显式挂载 `fast-control/model-route/plugin.mjs`（依赖 `llm` 服务），由宿主组合负责其放置范围。
