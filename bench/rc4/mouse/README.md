# 窗口鼠标捕获与键鼠混合清理（M1、K3）

先遵循[隔离宿主规则](../host/README.md)和[键盘复验说明](../keyboard/README.md)。这是独立 Win11 实验室的公开窗口回归，不是系统鼠标微动基准。禁用系统输入，禁止宿主桌面代跑；未经本次明确授权和独占分配连预检也不运行。

工作树必须是已审查的 `rc4/t06`，干净并包含 `integration/rc4-sync`。公共入口只接受下面的固定场景，不接受修订、脚本或用户配置。每轮重新导出同一 HEAD 的生产输入，依赖离线锁定，旁置、只读共享、来宾隔离目录和白名单沿用公共入口。本单中转和原始证据位于主工作树 `.scratch/rc4-sync/evidence/06/<id>`。

```powershell
node --test bench/rc4/host/*.test.mjs bench/rc4/keyboard/*.test.mjs bench/rc4/abba/*.test.mjs
# 下面每次只能执行一条；先告知、获准，逐轮人工检查，不能拼成批处理。
node bench/rc4/host/verify.mjs mouse-capture   # 原始单键反例
node bench/rc4/host/verify.mjs mouse-buttons   # 无按下的 up、左右中、组合、重新定位
node bench/rc4/host/verify.mjs mouse-mixed     # 持有、双连接、错窗、失效和四条清理路径
node bench/rc4/host/verify.mjs mouse-keyboard  # K1 和原始 K2/K3
node bench/rc4/host/verify.mjs mouse-pairs     # K1 及扩展 K2/K3
node bench/rc4/host/verify.mjs mouse-recipient # K4
# 每轮仅用该轮 Evidence: 对应的绝对路径离线重读；没有回执不能当作通过。
node bench/rc4/keyboard/replay.mjs "<单轮 Evidence 目录>"
```

- `guest.mouse` 包含独立 WinForms 消息、位置、接收者 HWND、系统指针采样、按键扩展位对应的名称及操作边界。`before.png` 与 `after.png` 应为同一随机标题的蓝绿双面板；混合窗口还有重建按钮。原始最小反例首版曾沿用 `guest.keyboard` 信封。键盘场景沿用原图、原回放和[接收者判据](../keyboard/recipient.md)。
- 面板只被动记录队列消息，不设置系统捕获。UIA 找到面板中心，移动用 window-message，左、中、右对应掩码 1、16、2。末键前仍送原控件，末键后正常命中另一面板。未持有的 up、错窗及跨连接 up 必须 `INPUT_NOT_HELD` 且没有收件。
- `mouse-mixed` 只有一个测试进程，含主窗与副窗。两客户端由同一已验证的共享服务处理；另一连接继续持有右键和 F8，直到主动关闭 stdio。检查 `close` 中正常退出、未强杀、时间戳及独立逆序收件。断连时间上限沿用 Windows `graceMs` 默认 60000 ms；自然关闭不等同于原生通信突然丢失。
- 真实取消用标准 `notifications/cancelled`，在独立面板收到 middle down 后针对该连接当前在途请求发送。要求同连接随后串行程序在原程序的 30 秒等待结束前返回、持有为空、逆序消息齐全。重置以 `cua_reset` 清空环境的真实答复、旧变量消失和重新选择为证；程序错误另有专用标识。已显式释放的中键不能补发。重建按钮由 invoke 触发；旧目标失效后，首次松开只能报 `WINDOW_CHANGED` 且该项立即退账；剩余失效按钮不能阻断 F9 的释放。
- 同控件按消息顺序精确核对，跨窗不比较应用处理时序。原生 `HeldInputChecks` 另以派发回调断言跨窗顺序、取消竞争、断连超期和重复清理。定向拒投、部分入队和组合动作不在本单结论中。
- 严格检查真实宿主、运行时版本、补丁和进程、源码与双端产物、输出及清理。每轮核实清理回执、空残留、旧安装不变、原件可重读并查看全部图片后再开始下一轮。异常身份、未知状态、忙、锁定或清理异常即停止并报告。保留失败和排除轮，不能将机器红灯改为成功。
