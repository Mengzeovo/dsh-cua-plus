# P1 · 拒投、目标失效与应用效果

遵守[隔离宿主约束](../host/README.md)和[双框运行要求](../keyboard/README.md)。只能在明确获准且独享专用来宾、已告知受控窗体范围并获准临时旁置时逐条运行。使用干净 `rc4/t07` 独立检出并包含本地集成尖端；不接收修订、配置、脚本或故障参数。沿用每轮新 Doctor、只读共享、离线锁定构建、空白 home、按 ID 的临时链接及授权。本单中转和证据只在主工作树 `.scratch/rc4-sync/evidence/07/<id>`。严禁改宿主配置、使用系统输入、日常应用或受限基准。

```powershell
node --test bench/rc4/host/*.test.mjs bench/rc4/keyboard/*.test.mjs bench/rc4/abba/*.test.mjs
# 以下每次仅一条。每轮清理和离线核对通过后再开始下一轮。
node bench/rc4/host/verify.mjs dispatch-fixed      # 01 固定 7cc40ad1 + 测试边界，产品失败应退出非零
node bench/rc4/host/verify.mjs dispatch-candidate  # 本单 HEAD + 同一测试边界
node bench/rc4/host/verify.mjs dispatch-business   # 以下均为未插桩 HEAD
node bench/rc4/host/verify.mjs dispatch-buttons    # M1 三键
node bench/rc4/host/verify.mjs dispatch-mixed      # K3 混合/取消/断连及双连接
node bench/rc4/host/verify.mjs dispatch-pairs      # K1–K3
node bench/rc4/host/verify.mjs dispatch-recipient  # K4
node bench/rc4/keyboard/replay.mjs "<Evidence 单轮绝对目录>"
```

## 取证层次

- `probe.mjs` 仅对临时 Git 导出做两处确定性接线。唯一替身 `Boundary.Post` 只替换原生投递边界；拒绝项既不调用系统也不捏造真实 Win32 错误码，其余项只调一次原 `PostMessageW`。`Boundary.cs` 取自驱动提交，不在产品工程或载荷清单内。核对 `build.inputs` 原始摘要、`build.probe` 插入件与编译输入摘要、`build.log`，再核对双端 `files`、补丁与服务进程身份。不能把定向拒投的 EXE 当成普通构建。后续 P2 应在同一边界静态定义序列，另登记模式和分区，不给正式构建加开关。
- 受控窗口由两个真实 `cua-mcp` 连接选中。观察者每次截图后，执行者先被拒，再真正派发。MCP 不运行模型 pre-step；测试构建在真实 `Execute` 返回或报错后，作为**独立原生断言**调用 `WindowActivity.Take` 取观察连接的待发通知。它只取走已生成的通知，不新增、清除或续期监视，不代表模型收到提醒。检查 `guest.mouse.trace` 的 `actor/observer`、`notices`、`result/error`、原生逐次入队，与 `steps.raw` 及独立 `events` 交叉核对。
- 有效目标的 F9 按下、F8 松开、左键按下和松开分别拒投。检查无虚假活动、后续实际投递触发一次通知，以及程序错误时仅补欠原接收者的释放。双击间隔内连按中键首次拒投，第二次必须仍是普通按下。最终清理拒绝中键松开，仍释放 F8；只列 F8，重复清理无补发。
- 控件在真实收到右键按下或中键松开后自行计时销毁。测试边界只在指定右键松开或按下时有界等待，必须记录进入时有效、拒投时已失效。两种情况都应报 `WINDOW_CHANGED`。原控件消失后不得改投或继续占用捕获。时间窗未命中、无计时回执或消息缺失不能算通过。
- `dispatch-business` 不替换投递。靶子记录并吃掉普通回车，不执行默认按钮；要求成对收件、返回成功且计数仍为 0，再正常调用按钮并读回 1。配对和跨连接入口沿用[原鼠标场景](../mouse/README.md)与[接收者判据](../keyboard/recipient.md)。

离线回放核对原始记录及图像字节，历史红灯仍非零退出。人工核对本次全部图像：随机标题一致，定向场景初始与观察时为双面板，最终按销毁进度减少；业务对照前后计数 0 → 1。检查 `hostCleaned`、`cleanup.cleaned`、空 `remaining`、原安装摘要未变及所有原件可读。忙、锁定、身份不明、异常残留、清理或回执缺失立即停测并报告，不代跑、不批量清理。

## 08 · 组合操作、部分派发与必要释放（P2）

遵守上文全部授权、只读共享和来宾隔离约束；仅从干净的 `rc4/t08` 检出、包含集成尖端时运行。本单只使用主工作树 `.scratch/rc4-sync/evidence/08/<id>` 中转和留证。命令各自带独立 Doctor、离线锁定构建、隔离配置、真实身份核验和退出清理。**每次只跑一条**；逐轮重读 `doctor.json`、`build.log`、`guest.json`、`report.json` 和全部 PNG，按上文复核清理与原安装再继续。无独占分配禁止运行，忙、锁定、未知状态、身份或清理异常立即停止。

```powershell
node --test bench/rc4/host/*.test.mjs bench/rc4/keyboard/*.test.mjs bench/rc4/abba/*.test.mjs
node bench/rc4/host/verify.mjs partial-key       # 最小 Shift+F9 反例，P1 边界拒绝 F9 down
node bench/rc4/host/verify.mjs partial-fixed     # P2 固定 07 生产源码 1aba533f，预期非零
node bench/rc4/host/verify.mjs partial-candidate # 同一 P2 矩阵与当前 HEAD
node bench/rc4/host/verify.mjs partial-single    # 原 P1 完整矩阵与当前 HEAD
node bench/rc4/host/verify.mjs partial-normal    # 以下均无探针，业务成功与忽略反例
node bench/rc4/host/verify.mjs partial-pairs     # K1–K3
node bench/rc4/host/verify.mjs partial-recipient # K4
node bench/rc4/host/verify.mjs partial-buttons   # M1
node bench/rc4/host/verify.mjs partial-mixed     # K3/M1，含独立连接取消、重置和断开
node bench/rc4/keyboard/replay.mjs "<本轮 Evidence 绝对目录>"
```

- `partial-key` 必须只在 origin 收到成对的 Shift，真实靶子在松开时以 `GetKeyState` 核对被拒的 F9 也没有置位；对比脚本错误、原生入队、独立消息和观察者的实际活动队列。
- `partial-fixed` 和 `partial-candidate` 复用原生投递边界，受控导出只把 `PartialBoundary.cs` 编入临时构建。序号按原生方法独立计数；`!` 只拒绝这一笔，`~` 在实际入队后取消本次操作关联的真实令牌，模拟时序而非模型或用户发起的取消。其余消息均走原 `PostMessageW`。字符拒投时 Win32 错误号不作证据，核对真正的 `INPUT_BLOCKED` 及既有原生字符检查。活动断言仍为原生 `Take`，不是模型界面提示。
- 同一观察者逐步截图；按 `guest.mouse.steps[].before/end` 对照 `events` 和 `trace`，检查目标、异常码、部分效果提示、持有、次数、掩码及最后已受理位置。首条拒绝没有活动；单步移动返回 false，其余首拒由原有输入受阻错误明确零入队。部分成功不得重放整套操作。普通松开被拒只再作一次必要清理，清理也失败仍要尝试其余欠账，失效目标不可转投。拒投和取消须分别可辨。
- `partial-normal` 的随机标题前后一致。观察靶子独立按 Shift+F9、WM_CHAR 序列、完整左击和 20 步拖动更新计数。按普通回车时窗口吃掉真实消息，提交数仍为 0；随后只调用一次按钮，回读提交数 1，效果行 `Chords 1 Text [abc] Clicks 1 Drags 1`。双面板控件不移动系统指针。P1 和 K/M 沿用原图及原判据。
- 固定版和当前版分列后端修订、驱动修订、源摘要、探针及双端载荷。正式未插桩证据使用同一干净 HEAD；跨提交程序集含修订元数据，不混算 EXE 摘要。历史回放不代替本轮现场。
