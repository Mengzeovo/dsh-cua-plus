# 原装对照：只读离线导入

从隔离检出根目录执行。两个命令只读 JSON，不启动宿主、模型、虚拟机或桌面；退出 0 仅表示完成判读，使用方必须检查返回值。

```powershell
node --test bench/fast-control/stock-analysis/stock.test.mjs bench/fast-control/stock-analysis/import.test.mjs
# 旧驱动的原装首场：前台环境不符、缺冻结组；分析返回 comparable=false，operationMs=null。
node bench/fast-control/stock-analysis/stock.mjs 1 D:/0-CodeVault/dsh-cua-plus-v031/stock-speed/bench/results/runs/rc4-93f9c736-e723/report.json
# 每个宿主/上下文模式单独一份。$expected 为独立冻结的 sha256:<64 位小写十六进制>，不能从待验文件自认。
node bench/fast-control/stock-analysis/import.mjs $expected $reportPath
```

- `analyzeStockPair([{exitCode, report}, …])` 或 `stock.mjs EXIT REPORT [EXIT REPORT]`：只对同一 `form` 或 `delayed` 的两个不同运行 ID 比较。要求驱动 `fd0edb6`、内置 `0.3.0-rc.4` 对冻结 `7a99a8c`（`0.3.1-rc.1` 归档），不能用新候选替换。复查报告中的指纹、收件、时钟与清理；不重新验证二进制、截图或运行环境。`comparable=true` 也只给出单次无模型工具操作耗时，不给整任务倍数。
- `importPerformance(report, expectedCandidate)` 或 `import.mjs`：只接受 [perf031](../perf031/README.md) 的 `perf031/v1` 合成分步基准对注册候选。校验 105 对的身份、次序、成功行与独立收件判定、统计一致性；拒绝烟测、批次异常、缺组和错版。`accepted=true` 表示结构与汇总一致，不是全成功或数据真实性认证。正式每组 30 对，失败留分母；仅双方成功计时，无合格配对则分位数、节省和倍数为空。
- 未来 S（原装 + 同一主模型）、P（新 Plus + 同一主模型）、K（同版 Plus + Kimi Low）尚无同场数据，`live` 均为 `null`。不得把上述两类数据拼成 S/P/K，不替代 09 历史 A/B/C 验收。
