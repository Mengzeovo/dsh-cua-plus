# rc.4 双基线校准、正式配对与离线复算

这里没有登录、安装、启动虚拟机或移动系统鼠标的入口。默认命令只生成计划或读取回执。运行要求 Node 24；在干净隔离工作树根执行。不要拿旧 `harness/ab.mjs` 的三文件默认值、补丁名称或全目录历史中位数作结论。

## 11：校准

```powershell
node --test bench/rc4/abba/*.test.mjs
node bench/rc4/abba/plan.mjs
node bench/rc4/abba/replay.mjs --historical-02 <02的rc4-e3157bc5-3f10目录>
```

第三条只用 02 真样本检查污染拒绝，不计入校准。测试里的历史 JSON 只校验格式解码和错误识别，已知数值只测统计公式。上述操作均不能证明实机功能、实测性能或 05。

校准用 `plan.mjs` 的 `nativeSource(feature)`。`abba-A-native` 选已核验 rc.4 内置，来源标签提交 `22a53e17`，不加载补丁；`abba-V-native` 选 v0.2.0 剥离提交 `064a2dcc`；`abba-B-native` 选未修复的 `7cc40ad1`，不是冻结候选。后两者均要求从各自固定 Git 对象新建 Release 构建，核验输入、exe、JS、补丁和包内文件摘要；可共享相同 JS 字节，不能靠改名切换。工具版本看干净工作树 `revision`，不能据此推断生产源码。

真实场景只由公共 host 驱动静态登记。先获得本轮临时旁置与独占授权、告知占用，依照 `../host/README.md` 逐项执行 Doctor、启动、授权和清理；每版新 ID、新目录、新 home，只允许本轮 WinForms 冒烟。忙、锁定、拒绝、不明身份、残留、清理或回读异常立即停，保留失败。

获准后逐次调用 `node bench/rc4/host/verify.mjs abba-A-native`，再以 `abba-V-native`、`abba-B-native` 分别调用同一入口。每次必须退出 0，人工核对本次 `Evidence:` 下的原始回执、截图和清理后才继续。只在 `evidence/11/<id>/transfer` 中转；Plus 沿用 03 按哈希固定的四个 pnpm 文件和本轮 home 离线 link。`clean-head` 仅为后续受审场景的内部源码选择：须检查工作树干净，工具提交等于实际 HEAD，且按固定输入清单导出；当前不存在接受该名字、文件名或任意提交的实验室命令。三份独立结果齐全后再离线执行：

```powershell
node bench/rc4/abba/replay.mjs <实测驱动完整提交> <本轮A目录> <本轮V目录> <本轮B目录>
```

逐份人工查看 `native.png` 标题、标记和确认控件。脚本复核双端归档、进程样本、补丁、事件、图片字节与清理，并只在内存副本做污染反例。Plus 需要 03 的三参数 `checkProvider` 与 `build` 清单，旧二参数守卫会拒绝，不得绕过。某版不兼容即记未校准，不能改用 rc.2。

## 12 / 14：正式配对契约（不是校准已运行的内容）

**每版只构建一次。** 03 不同临时路径的重复构建中，即使 EXE 和 JS 一样，`CuaProtocol.dll` 仍可能不同。12 分别从独立固定提交导出 V 和冻结 B，按 `host/plus.mjs` 固定清单和离线锁定参数生成 Release，把两份 `plus/` 白名单载荷、完整输入与输出 SHA-256 清单、构建日志、工具提交和宿主 `runtime` 在共享中转区外封存，独立核验并记录封存清单摘要。不要把本次 11 的临时文件拿去复用。

14 在首轮之前把**已审的测量值**写入下述计划的 `artifacts={A:runtime,V:buildV,B:buildB}`，并封存该计划及其摘要。`next` 在第一步前即检查清单；每轮从只读制品建立新隔离副本，按白名单复量所有文件，与预封存值逐项比较，任何变化（含 DLL）均停。不得按轮重新构建、取首轮结果反填、放宽比对或仅锁 EXE 与 JS。调用方在打包前和来宾操作前均须以 `checkArtifactRun(batch, variant, {runtime,build})` 核对；`review` 还检查逐轮双端原始数据、同版唯一制品。各轮 ID、归档哈希、进程、home、日志、靶子必须另取，与固定制品分列。若制品丢失或变更，保留失败，重新冻结、重新整批取证。

1. 12 记录无诊断的干净工具提交及独立候选提交。14 在本批新证据目录预先保存 `node bench/rc4/abba/batch.mjs <工具40位SHA> <冻结候选40位SHA>` 的输出为 `batch.json`；省略候选只能预演。保留原计划、顺序、开始时间与所有失败。A→B、B→A、A→B，再 V→B、B→V、V→B，不跨组借用 B。每组每版三轮，各 23 项；只有第一组 B 的三轮算 69 的分母。

2. `batch.mjs` 的 `next(batch, reports)` 校验既有前缀后仅返回下一项 `{slot, source, args}`，无权启动任何进程。由获准的串行公共驱动执行，按 `slot.id` 和独立目录重新 Doctor、切换真实构建；A 清除补丁及 Plus 目录覆盖，V/B 分别选固定源码及其测试补丁。不要直接把外部字段当路径或参数。每轮记录控制条件和实际身份，固定每版构建字节，禁止把整套件交给仅支持单一连接的 native 入口。07 的双连接/独立 home 需专门核验，不能放宽冒烟的唯一提供方约束。

3. 正式套件需由后续公共驱动白名单接入，不能在宿主机执行。只在授权来宾临时根的 `bench` 下按 `regularCommand()` 返回的固定参数启动 Node：7 个显式文件、20 个叶子、禁用并发测试文件，绝不执行 05。`reporter.mjs` 记录叶名、上级套件、文件、耗时、失败与跳过；每个有效指标文件都来自本次新目录，`DSH_CUA_ENV=vm`，变体 A/V/B 与真实补丁、辅助程序路径交叉核对。01 单格只有目标断言，故常规 20 叶对应 19 行，全部 23 叶对应 22 行。不得以行数推定通过或覆盖。

4. 保留 02/03 的 `report.json`、`doctor.json`、原始 `guest.json`、Plus `build.log` 及各 ID 的独立证据。`guest.slot` 必须原样对应计划；`guest.test={args,exit,stdout,stderr}`，stdout 为逐行 JSON；`guest.rows` 为 `harness/results` 的原始记录。保存 `guest.environment`、`guest.controls={windows,processes,timeoutMs,warmup,dataHash,diagnostics:false}`（实测同负载、同策略、同数据摘要）以及实测进程样本、靶子事件与原始图像；按每个步骤另审正确数、事件次数、能力与重试，不能靠末值猜测中间事件。

5. `probes.mjs` 的 `measure({cua,fixture,receipt,recheck,coldStartMs})` 由获准来宾调用。先沿用 `startListFixture({items:3000})`、`openFixtureWindow`/`selectWindow` 精确定位全新临时 Edge 窗口，公共驱动负责本轮授权、重检、finally 关闭及双端清理。`coldStartMs` 独立测连接启动至能力确认；不得把首读、预热计入稳定样本。按原发现与空差分探针方法，验两种公开枚举结果集合一致；`cua.getState()` 是公开门面枚举，不冒充原生私有协议读树，三档完整树耗时另取 02 最终成功读树。35 帧中只取严格的空通知，非空单列，最后一帧必须为空并实际按中第 2991 项且一次。真实变化看 03 的四组五轮反应值。

6. `node bench/rc4/abba/review.mjs <batch.json>` 只回读同目录下计划中的 ID。输出预期、实跑、缺测、错误及可比项，证据不完整返回非零。`review(batch,reports)` 不从旧归档或环境变量补 05；缺证始终列出 100/300/800 三项，最多报告其余 20 项，不能宣称 69/69。**不存在启用 05 的命令或开关**。若将来有单独授权且确经独立审核的同批专用证据，只向 `review` 第三个参数传外部审核方固定的 `Map<运行ID,原始文本SHA256>`，不得从未审核报告自行生成。对应 `report.restricted05` 是原始 JSON 文本，含该 `slot/controls/runtime/archive`、授权依据 `approval`、`ok/cleaned`、测试 `test` 和三条 `rows`。审核须逐次确认后台设值和打字的真实效果、等待、让路及双端清理；非同期、无法关联或不合规的记录不可接入。

7. `analysis.mjs` 使用最近秩 p50，不预先取整，按轮内、再三轮，报告每轮分母和 B/A、B/V。探针每轮每项至少 30 个有效热样本。失败、缺失、零分母、不同能力或条件不可据以计算优势。至少两对 B 慢于 V 且中位时间同时超过 10% 和 2 ms，或 V 原优于 A 而 B 反慢，须保留原批并新建同条件复测批。复测仍越 V 线阻断；不一致先查因，不择优。`complete` 仅表示机器证据与初筛，不替代复测查因、效果和人工审查。
