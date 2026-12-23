# 02 任务内受限模型路线：实现、隔离宿主证据与复验

本目录交付 v0.3.0 工单 `02-model-route` 的已授权实施部分：无桌面权限的受限模型判断入口，在隔离的真实 DSH `0.3.0-rc.4` Host 中实际加载插件与 `LlmRuntime` 验证。
**不改默认插件行为**：未改根 `package.json`、`cordis.patch.yml`、`lib/windows.js` 或任何日用配置；默认关闭语义由每次任务的显式许可与宿主策略共同把关。

## 1. 文件与运行入口

| 路径 | 作用 |
| --- | --- |
| `fast-control/model-route/index.mjs` | 核心纯 JS 模块 `createModelRouteManager(host, options)` 与 `defaultHostPolicyResolver(host)`；零外部依赖、零 Node 文件/进程/网络导入 |
| `fast-control/model-route/plugin.mjs` | 可独立挂载的 Cordis 插件入口：`name = cua-plus-fast-model-route`，`inject = ['llm']`，通过 `ctx.provide('fastModelRoute', manager)` 暴露服务，`ctx.effect` 在卸载时关闭管理器 |
| `bench/fast-control/model-route/model-route.test.mjs` | 公开接缝单元/契约测试（普通 Node 直接运行） |
| `bench/fast-control/model-route/isolated-host-worker.mjs` | 在 `ELECTRON_RUN_AS_NODE=1` 纯 Node 子进程中挂载真实 `Context`、`LlmRuntime`、`SubagentModelSelectionConfig`、宿主 `llm/stream` waterfall、本地离线 `LlmAdapter` 与上述插件，执行端到端断言并输出 `T02_EVIDENCE=` JSON |
| `bench/fast-control/model-route/host-integration.test.mjs` | 从普通 Node 启动隔离 Electron-as-Node 子进程跑真实 Host 套件，并验证试用入口两种模式 |
| `bench/fast-control/model-route/trial.mjs` | 最小无权限试用 CLI：默认纯离线契约模式；`--host` 跑真实隔离 Host |

## 2. 预确认公开接缝（TDD 只在此测试，不扩大）

按规格 `Testing Decisions A` 的 **无动作判断** 层与工单 02 用户可见结果：
- 主入口：`manager.startTask({ taskId, mainRoute, grant })` 返回任务会话；调用方只调用 `session.judge(input, { signal }?)`、`session.revoke()`、`session.cancel()`、`session.close()`、`session.status()`、`session.audit()`；Cordis 方式则通过 `inject: ['fastModelRoute']` 获得同一 `manager`。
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
- **候选编号与历史隔离**：编号含会话序号与判断序号（`t{s}-j{j}-c{i}`），跨任务、跨判断均不同；模型只能回传当前这一次判断集合内的编号（旧编号/他任务编号拒 `CANDIDATE_OUT_OF_RANGE`）。`priorDecisions` 只保存已脱敏截断的子目标和结果摘要（`choose:<index>`/`stop`/`handoff`），长度不超过 `maxHistoryTurns`，绝不回灌模型原文。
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

## 6. TDD 红→绿记录

| 切片（公开接缝） | RED 实测现象 | 最小实现与结果 |
| --- | --- | --- |
| S1 两次判断复用路线与上下文 | `ERR_MODULE_NOT_FOUND` 找不到 `fast-control/model-route/index.mjs`（1 fail） | 建立会话/`prepareCall`/文本收集，1/1 通过 |
| S2 授权矩阵与默认宿主策略 | 功能关闭仍返回 `proposal`、无默认 `policyResolver` 抛 TypeError（2 fail） | 加入 `checkGrant`、策略状态映射、`subagentModelSelection` 默认读取，3/3 通过 |
| S3 结构化输出/工具拦截/候选作用域 | `parseProposal` 直接抛 `SyntaxError`、旧编号未拦；测试中另抓到会话编号闭包晚绑定导致两任务同号的**真实 bug** | 严格 JSON/键白名单/候选 Map/工具块与 finish 分类；捕获 `sessionToken` 常量修复闭包，5/5 通过 |
| S4 脱敏、字段白名单、大小限制与审计 | 多余字段与路径/令牌原样发出（2 fail） | 白名单字段校验、敏感模式脱敏、不可脱敏拒绝、UTF-8 上限、只记元数据审计，7/7 通过 |
| S5 前/在途/两次间取消撤销、非合作迟到隔离、超时并发 | 缺少 `revoke` 方法、取消前仍返回 `proposal`、宿主策略撤销未生效（3 fail） | 信号融合 + `nextOrAbort` 竞速 + epoch/状态复核；首轮实现仍因 `await iterator.return()` 排队耗时 93ms 触发 `<70ms` 红，改为非阻塞 `requestCloseIterator` 后约 5–15ms 返回，10/10 通过 |
| S6 摘要许可字段与关闭后拒绝 | `permissionSource` 为 `undefined`（1 fail） | 返回摘要补 `permissionSource/dataDestination`、manager 关闭态，11/11 通过 |
| S7 真实隔离 Host 插件挂载与最小试用入口 | 工作进程缺 `isolated-host-worker.mjs`/`trial.mjs`（2 fail），补齐后另暴露测试脚本 worktree 根少算一层 `..` 的路径错误 | 修正为向上三级目录后，真实 `LlmRuntime` + `SubagentModelSelectionConfig` + `llm/stream` + 插件首跑 54 断言即通过；再补真实宿主下非合作永久挂起超时断言（共 60 项），连同单元测试 13/13 通过 |
| S8 合入前回归补足（task-9） | 新增 `regression-fixes.test.mjs` 8 项公开接缝反例首次运行 **0 pass / 7 fail / 1 cancelled**（`resolvePolicy` 永久挂起触发 runner 2000ms 超时；外部突变 `grant` 改变结果；prepare 期间撤权/过期仍派发 prompt；缺失或不符生效档位、超额 `maxTokens` 仍返回 proposal；在途流期间宿主撤权后仍交付合法 choose 并写历史；未知 finish `paused` 被当成有效建议；`role` 含私钥/自定义不可脱敏标记未拦；20,000 字符可压成短占位的原始路径绕过大小限制；含空格路径泄漏 `My Private Docs` 等私有名称） | 冻结 `grant` 深快照；`resolvePolicy` 纳入融合超时信号；prepare 后与流结束后重查策略/过期并核对实际档位与输出/调用额度；`finish.kind === 'stop'` 白名单；`role` 纳入脱敏与不可脱敏检查并限制原始字段长度；扩充路径/password/Bearer 脱敏。复跑 21/21 全绿。另清除 `model-route.test.mjs` EOF 多余空行，并把测试/试用/工作进程改为纯 `DSH_NODE_EXECUTABLE`、`DSH_INSTALL_DIR` 环境锚点 |
| S9 终审修正（review-fixes） | 新增 `review-fixes.test.mjs` 5 项公开接缝反例首轮 **0 pass / 5 fail**：同主模型 `provider/model` 或缺 `mainRoute` 仍 `proposal`；`/root/.ssh/id_rsa`、`/opt`、`/mnt` 等 POSIX 路径原样进入请求与历史；含路径/口令的 `taskId` 原样写入审计；无计数器时 `dedicatedRequests` 缺失而非 `null`；`trial.mjs` 用恒真表达式声称主路由未变 | 非主路线核对（`NON_MAIN_ROUTE_REQUIRED` / `MAIN_ROUTE_UNKNOWN`，主路线冻结快照）；通用 POSIX 路径与 `file:` URL 脱敏；审计安全标识/路线脱敏与大写枚举错误码白名单；基于 `dedicatedRequestCounter` 的 `dedicatedRequests`（未知为 `null`）与独立 `streamAttempts`；`trial.mjs` 改由主适配器真实 `prepareCall`/派发计数验证。复跑 26/26 全绿，隔离真实 Host 亦通过非主路线与 waterfall `dedicatedRequests=0` 断言 |

## 7. 工单 02 验收对照与剩余真实阻塞（不自行勾选本地工单）

1. **隔离宿主与真实路线记录**：已在隔离真实 DSH `0.3.0-rc.4` Host 中挂载插件与 `LlmRuntime` 完成验证，结果和审计同时给出 `permissionSource`、`dataDestination` 与实际命中 `provider/model/reasoningEffort`；专门测试证明目录可见（`isModelInCatalog`）既非授权充分条件、在非授权时也不阻止被显式许可的精确模型路由调用。
2. **关闭/未授权/策略未知/路线失效/档位不符/取消**：全部零 prompt 派发，主模型适配器计数保持 0，关闭后既有电脑操作与主会话模型不变（测试根本不触碰这些服务）。
3. **单任务复用与隔离**：两次判断沿用同一非主路线、不传工具、携带 ≤`maxHistoryTurns` 的短摘要；无子代理启动、一次性 `PreparedLlmCall` 每次新建且只派发一次；新任务候选命名空间与历史完全独立；`plugin.mjs` 只 `inject: ['llm']`，模块不导入文件或进程模块。
4. **脱敏与审计**：合成密钥/路径/邮箱/令牌标记均未出现在模型请求或审计 JSON；超长、超量、私钥/不可脱敏标记均在派发前拒绝。
5. **取消/撤销与超时**：覆盖首次调用前（调用方 signal 与 `cancel()`）、请求在途（合作型与忽略 signal 的非合作型）、两次判断之间（`revoke()` 与宿主 `allowedRoutes` 实时变更）；宿主侧在途超时（非合作挂起）也在真实 `LlmRuntime` 下验证；记录超时与迭代器清理。
6. **费用/安全接入与真实模型阻塞（未通过项保留）**：
   - **测试适配器不是真实获准模型**：隔离 Host 套件与试用均使用离线进程内 `LlmAdapter` 替身（`realModelTested: false`），**不能放行工单 04**。真实 `DeepSeek V4.1 Flash 1214` / `Kimi K3.2 Flash` 的已注册确切 `provider/model` 路由、账号配额与是否需联网计费，本次未读取 profile 凭据、未联网核实。
   - **预算口径（待负责人批准后才可实测）**：实测前须先冻结确切路由并查询当期价目（输入未缓存价 `p_in`、缓存读写价 `p_cache_r/w`、输出价 `p_out`），预算上限 = `计划样本数 × (maxInputBytes 对应最大输入 token 估算 × p_in + maxOutputTokens × p_out)`，预登记样本数、超时与最大重试次数（本入口内部固定 0 自动重试）；未取得费率前费用只能记“未知”，禁止按 0 元放行。
   - **宿主策略服务语义边界**：当前默认把宿主 `subagentModelSelection`（“子代理模型选择”设置）作为宿主显式许可来源并与任务 `grant` 取交集——这是保守 fail-closed 选择（该开关默认关闭时非主模型直连判断也会被拒绝）。若负责人希望“任务内直连辅助判断”独立于子代理委派开关授权，需要确认另一个明确的宿主设置来源/许可端口，再调整 `policyResolver`，不擅自绕过。
   - **数据去向粒度**：宿主公开 `LlmProviderInfo` 不含 `baseURL`，本实现把数据去向精确绑定到获准 `provider` 路由 ID（凭据与实际端点由宿主适配器内部持有）。若需 URL/域名级外发白名单，需宿主暴露已解析端点来源，或由 `llm/stream` 上层策略插件核验。
   - **宿主设置对在途外部 HTTP 请求的中止**：两次判断之间及流结束返回建议前都会重读宿主 `allowedRoutes()`（在途策略撤权后即使模型完成也不会交付建议或写入上下文）；在途立即中止传输由 `session.revoke()/cancel()/close()`、调用方 signal 或超时 signal 触发并传入适配器。宿主策略服务本身没有提供“撤销即 abort 在途请求”的事件信号，且远端服务是否即刻停止生成取决于适配器/提供方——本地已证明迟到结果不会进入决策或上下文。
   - **挂载集成**：本交付刻意不改 `cordis.patch.yml` 和根 `package.json` 默认入口。合并后若要在某个隔离组合中加载，须显式挂载 `fast-control/model-route/plugin.mjs`（依赖 `llm` 服务），由宿主组合负责其放置范围。
