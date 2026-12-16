# 计划

## 测试接口（已确认）

1. 对象接口层：MCP 连 `dsh --profile cua-mcp`，`cua_run_code` 执行固定脚本。能测单个操作耗时、各类应用的支持范围、副作用和失败码；测不到模型轮数和提示词效果。
2. 整任务层：第一层完整并优化后再引入。模型 `mycpa2/kimi-k3.1-pro`，每个用例 3 次。
3. 断言只看靶子记录的状态。

## 代表性用例

| 用例 | 靶子 | 暴露的极限 |
| --- | --- | --- |
| 1. 批量填 50 个字段 | 网页表单 / WinForms | 每步问模型和一次写程序的差距；setValue 与 typeText 的速度 |
| 2. 长列表找一项并点击 | 1000 行网页 / 资源管理器 | 控件树 2000 个上限、读树耗时、滚动借真鼠标 |
| 3. 等动态出现的按钮 | 网页（延迟 0.5–3 秒） | 程序内等待的反应延迟 |
| 4. 框架覆盖矩阵 | Win32、WinForms、WPF、UWP、Chromium | 后台点击、打字、invoke、setValue 在哪些框架失效 |
| 5. 用户同时在操作（运行前告知） | 另起进程模拟键鼠输入 | 等你停手带来的延迟和失败率 |
| 6. 截图成本 | 不同尺寸窗口 | 截图耗时和图片大小 |
| 7. 两个应用并行 | 网页 + 记事本 | 桌面操作排队对并行的影响 |
| 8. 画布拖拽 | 网页 canvas | 只能靠坐标和截图时的表现 |

## 用例状态（2026-12-17）

| 用例 | 文件 | 状态 |
| --- | --- | --- |
| 1 批量填字段 | `cases/01-form-fill.test.mjs` | 有解锁基线 |
| 2 长列表 | `cases/02-long-list.test.mjs` | 有解锁基线 |
| 3 动态按钮 | `cases/03-dynamic-button.test.mjs` | 能跑；正式基线待解锁重跑 |
| 4 框架矩阵（Chromium、WinForms 两种 DPI、WPF） | `cases/04-framework-matrix.test.mjs` | 能跑；锁屏时跑过一次，待解锁重跑；UWP（计算器）待加 |
| 5 用户同时在操作 | `cases/05-user-active.test.mjs` | 已写好；会模拟系统鼠标输入，默认跳过，告知用户后设置 `DSH_CUA_ALLOW_INPUT=1` 运行 |
| 6 截图成本 | `cases/06-screenshot-cost.test.mjs` | 能跑；待解锁重跑，并补一个内容复杂的窗口 |
| 7 两个连接并行 | `cases/07-parallel-apps.test.mjs` | 能跑（共用 home / 分开 home）；待解锁重跑 |
| 8 坐标拖拽 | `cases/08-coordinate-drag.test.mjs` | 能跑；待解锁重跑；网页 canvas 版待加 |

## 指标（初稿）

总耗时、单操作耗时 p50/p95、成功率、副作用次数（指针被移、前台切换、剪贴板被改）、失败码分布；第二层再加模型轮数和 token。