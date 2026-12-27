# F+ 同窗三字段离线分段计量

仅在提供 DSH `0.3.0-rc.4` 安装锚点的隔离测试环境运行。普通单测不需要安装锚点和基线。

```powershell
node --test bench/fast-control/perf031/protocol.test.mjs bench/fast-control/perf031/steps.test.mjs
# $baseline 是从 9ba84d8a2dc0fe52e4547cd0c4d304797fde952c 导出的根目录（其下有 fast-control）。
$env:PERF031_BASE = (Resolve-Path $baseline).Path
node bench/fast-control/perf031/measure.mjs ptc compact --smoke
node bench/fast-control/perf031/measure.mjs ptc compact
```

每次输出一份 JSON。分别串行运行 `ptc` / `dedicated`，`plain` / `compact` 控制候选是否精简。每份正式报告 `perf031/v1` 按 F+0、F+1、F+2 排列；每组预热 5 对，正式 30 对。阶段内奇数轮先基准、偶数轮先候选。同对只改变等长轮次侧标记；目标、时限、语义选择和验收条件相同。`--smoke` 各组只跑 1 对预热，标记 `perf031-smoke/v1`，没有统计结论。

- 冻结版 `cua_fast_form` 不接受三字段。基准是**合成单程序** `cua_perf_steps`，在当前相同宿主、守卫夹具与独立收件端内调用 `getState`、`setValue` 和 `invoke`，加载摘要核验过的冻结读取、上下文校验及判断管理器；不是在旧版原生三字段入口或原装 Computer Use 上实测。候选走注册的 `cua_fast_form`。两边均允许一次外层工具调用；内层操作数不代表模型往返。
- 要求三字段按顺序各写一次、逐项回读、确认时和终态一致、正确按钮一次及新回执。另核对主辅与会话、守卫、工具和收件记录。均无真实模型或桌面。语义组用锁定传输的 Kimi Low **替身**，候选与基准均需要 0/1/2 个判断；禁止从不同组推导选模提速。
- `wallMs` 从 `root.tools.execute` 前到返回后；不含宿主启动、生成任务、独立判分，不是用户端到端。`syntheticJudgmentMs` 嵌在该值内，不叠加。单独轮询等待、规划、汇报、真实模型时间及不可隔离的增益为 `null`。字节均为 UTF-8：外层参数与结果、所有状态返回、替身请求体与 SSE 响应体、请求内判断载荷分列，重叠部分不相加。
- 成功须按顺序填三次、确认一次，每次写后立即回读；`trace` 只保存操作名，便于复算，不含窗口原文、元素值或凭据。旧 v1 无该字段的报告仅能复核原计数，不能补证顺序。
- `pairs` 保留失败、超时和缺失。每侧 `totals` 按 30 轮统计，有缺失的字段合计为 `null`。时延只取双方均成功的同一批对，分别按最近秩计算 P50/P95；节省为基准减候选，倍数为基准除候选。样本不足不得据此宣称稳定提速。
- 批次异常或存在失败时退出码非零，先检查 `batchError` 与各组失败分布。无效或变动的代码快照直接拒绝；不得用其他版本补齐。
