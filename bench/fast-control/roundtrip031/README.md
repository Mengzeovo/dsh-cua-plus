# roundtrip031 — 单因素减少 `safeFormContext` 重复 captionKey 归一化

## 单因素定义

仅修改 `fast-control/forms/safety.mjs` 的 `safeFormContext`（4 行）：

- BASE：每个节点先经 `unsafeCaption(n.name)` 计算一次 `captionKey(n.name)`（`normalize('NFKC')` + 去除 `Cf` + `trim`），随后在 `version.test(captionKey(n.name))` 中**第二次重复计算同一个 `n.name` 的 `captionKey`**。
- 候选：每个节点在通过角色过滤后只计算一次 `const nameKey = captionKey(n.name)`，原 `unsafe.test(nameKey)` 与 `version.test(nameKey)` 复用该结果（`unsafe` 与 `version` 均无 `/g` 标志，无 `lastIndex` 状态，语义完全等价）。
- **不改动的部分**：所有守卫 `check()` / `bridge.status` 往返、每次 `observe()`（`getState` 程序派发）、写入后回读 `verifyFields` / `bindPendingEdits`、迟帧反馈路径 `after.tree === beforeTree -> sampleAfter(interval/2)`、写入次数、原生事件序列校验、取消与释放清理、本试验只用 `task.mjs` 与注入的内存接收器，不经过宿主 API 兼容代码。

## 同输入测量入口与独立基线对照

依赖：仓库根目录可运行 `git archive` 和 `tar`；纯 Node 运行，不需要宿主锚点或模型服务。

默认对照固定 BASE `bff7c33cbc2b4c9ec2b13863939ba22319e03798`（脚本自动 `git archive <rev> fast-control` 导出到临时目录，测量结束后自动清理）：

```powershell
node bench/fast-control/roundtrip031/measure.mjs --pairs 40 --warmup 10 --out-file <结果.json>
```

指定其他基线提交或负责人自己导出的独立基线目录：

```powershell
# 方式 A：指定基线提交号
node bench/fast-control/roundtrip031/measure.mjs --baseline-rev <40位commit> --pairs 40 --out-file <结果.json>

# 方式 B：指定已导出的 baseline fast-control/forms 目录（目录内需含未改动的 task.mjs、safety.mjs）
node bench/fast-control/roundtrip031/measure.mjs --baseline-forms <path/to/baseline/fast-control/forms> --pairs 40 --out-file <结果.json>
```

测量方法：

- 两次独立启动 Node，各进程内同时加载基线与候选。计数进程以源码锚点内存插桩统计 `captionKey` 调用和字符数；另一进程不插桩，单独使用 `performance.now()` 包围 runner 记录逐单耗时。两者均在结果中记录两臂 `task.mjs` / `safety.mjs` 的 SHA-256 以便核查。
- 同一份共享场景来自 `cases.mjs`：`dense-3`（196 节点三字段精确表单）、`dense-1`（196 节点单字段精确表单）与四个负例（归一化后重名、写入后守卫停止、版本标签、非预期静态标签）。
- 配对交替执行（第偶数对 before->after，第奇数对 after->before），保存每对原始计数与无插桩计时，并逐对校验除工作计数与耗时以外的所有指标完全一致（outcome、reason、observations、writes、verifiedSteps、bridge.status/arm/disarm/cancel 往返数、getState/setValue/invoke 调用数、原生事件数）。

## 离线正反例、计数红绿自证与可失败回归测试

```powershell
# 新增测试（自动拉起 Electron ELECTRON_RUN_AS_NODE=1 离线专用宿主 worker，不访问桌面/VM/模型）
node --test bench/fast-control/forms-host/roundtrip031.test.mjs

# 相关离线回归（不触发模型请求）
node --test bench/fast-control/forms/task.test.mjs bench/fast-control/forms/throughput.test.mjs bench/fast-control/forms/registration.test.mjs bench/fast-control/forms-host/registration.test.mjs bench/fast-control/forms-host/dispatch031.test.mjs bench/fast-control/wait/wait.test.mjs bench/fast-control/sequence/example.test.mjs
```

测试内容：

1. **计数红绿自证**：真实导出 `git archive bff7c33` 基线，断言候选在 6 个场景上的 `captionKeyCalls` 严格小于基线且字符数减少；同时断言 BASE 对 BASE 的 `<` 判据不成立（无改动不会误报绿），且候选重复运行计数完全一致。
2. **守卫/写入/回执不变性**：上述所有场景下，候选与基线的 `bridge.status` 往返数、`getState` 观测数、写入/确认次数、取消与解绑次数、结果字段完全一致。
3. **可失败回归（mutant 测试）**：在临时目录构造两种「跳过检查」变体（删掉 `version.test(nameKey)` 或删掉 `unsafe.test(nameKey)`），断言负例确实会把变体抓出来（变体通过检查继续写入，而候选在写入前以 `UNSAFE_VIEW` 拦下且 0 写入）。
4. **真实注册专用宿主轨迹**：在当前安装宿主（离线 `offlineVersion` 允许的构建，本次为 0.4.0-rc.1，报告明确记录 `hostVersion`，绝不伪装 rc.4）上用 `openHost(true)` + `installFastForm` + 真实 `bindCua` 注册执行 `cua_fast_form`，覆盖本地三字段精确正例、重复字段、写入后守卫停止、取消、异常/非静态标签五类路径，验证写入回读顺序、原生回执、监听器清理（`active === 0`）与 `PRIVATE_TREE` 不外泄。

## 反馈设计

- **任务内反馈回路（保持不变）**：本候选不改变 `task.mjs` 已有的反馈闭环——写入后必须回读新 `snapshotId`；若迟帧导致回读树与写前完全一致，只允许一次 `sampleAfter(interval/2)`（先 `check()` 守卫与授权状态再观测）而绝不重发写；第二次仍不一致即 `VALUE_MISMATCH` 停止并解绑；模型分支的选择前/后 `check()` 与 `STALE_PROPOSAL` 校验也不变。
- **给负责人正式验证的反馈判据**：将「非工作指标恒等」作为反馈熔断条件——若正式离线或实机轨迹出现 `bridge.status` 次数、`observations`、写入次数、读回次数、失败原因码或回执任一与基线不同，应立即判为不等价而非收益；只有当这些安全与往返维度全部恒等时，才把归一化次数下降及局部 CPU 差值作为辅助维度汇报，并与整单墙钟耗时分开列报。
