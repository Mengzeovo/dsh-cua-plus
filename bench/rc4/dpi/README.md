# 高 DPI 窗口截图与按图定位（任务 10）

## 离线复核

在独立工作树根用 Node 24 执行。不会连接或启动虚拟机、宿主或窗口。

```powershell
node --test bench/rc4/dpi/guard.test.mjs
node --check bench/rc4/dpi/scenario.mjs
# 已有本轮原始 guest.json 后，只复算场景判据：
node --input-type=module -e "import {checkDpi} from './bench/rc4/dpi/guard.mjs'; import {readFileSync} from 'node:fs'; import assert from 'node:assert/strict'; const g=JSON.parse(readFileSync(process.argv[1])); const result=checkDpi(g); assert.deepEqual(result,g.dpi.summary); console.log(result)" '<本轮 guest.json 路径>'
```

合成图片仅用于离线测试守卫。复算通过也不替代公共入口的身份、构建、实际授权、原安装未变化、双端清理和人工读图检查。

## 实机接入契约（不能单独启动本模块）

- 仅由公共入口维护者静态登记 `plus-dpi`，证据分区 `10`。沿用任务 03 的候选构建、只读传输、预检、隔离及身份守卫。登记完成且负责人明确分配本轮专用 Win11 后，告知占用，再从干净工作树执行 `node bench/rc4/host/verify.mjs plus-dpi`。未登记时不得绕过公共入口。忙、锁定、环境或身份未知、清理异常立即停止；不得更改缩放或启用系统输入。
- 场景白名单为 `bench/rc4/dpi/{Fixture.cs,scenario.mjs,guard.mjs,png.mjs}`，另用既有 Plus 公共模块和 harness。不带普通 `Fixture.cs`，仅在空来宾副本复制本单靶子，复用 `startNativeFixture` 和相同的 EXE 白名单。依次新建窗体，不并行；每项操作前 `recheck(pid)`。
- 来宾调用 `scenario.mjs` 的 `run({ cua, id, receipt, recheck })`。`receipt` 含 `feature=plus-dpi`、当前 `machine/id/environment`、已核验能力与 PID 的 `samples`。驱动负责在 `finally` 关闭每个靶子。公共层必须继续核实空场、授权和双端清理，不使用键盘判据。
- 保留每轮原始 `guest.json`（含失败）、`report.json` 和构建日志。宿主端再次 `assert.deepEqual(checkDpi(g), g.dpi.summary)`，其中 `g` 为原始来宾回执。可将 `g.dpi.windows[i].shots[j].png` 按 Base64 解码为本轮 `dpi-i-j.png`，文件名只能来自受控序号。人工逐组核对窗口标题、画布文字和唯一洋红标记。后端来源、工具 HEAD、打包摘要和实际提供方须分别记录。

## 判据

1. `windows[0..2]`：与 06 相同三档实际窗体外框，分别五次独立截图。每次恰有一张有效 PNG；核对返回尺寸、PNG 块校验、完整像素及唯一洋红靶标，不能复制一次调用充数。专项靶子含可视标记，不用于性能比较。
2. `windows[3]`：与 08 相同 800×600 画布和三组相对拖拽。每组前重新截图；独立 `down/moves/up` 和实际外框用于复算起终点，各轴误差最多 10 px。
3. `windows[4]`：旧图定位后通过公开 `invoke` 启动靶子自己的改尺按钮。窗口宽度逐步增加，不更改显示设置。要求 `SizeChanged` 实际落在失败捕获的起止时刻之间，并且原生拒绝原因明确是捕获中变尺。稳定后、刷新观察前，在同一测试窗体对旧图坐标做一次反例探测，必须因尺寸失效被拒且无鼠标事件。再取新图才能命中一次。无时序交叠、超时、拒绝原因不符都不是通过。
4. `windows[5..]`：在现有高缩放下，测试 DPI 未感知的奇偶逻辑宽高组合。用独立 DWM 可见框、窗口句柄、实际窗口 DPI、前后窗口身份和事件排除真实变尺。等尺寸仅作对照，保留全部尝试；第一张不等尺寸图必须在原补丁限额内。仅用公开 PNG 解出的绝对像素点击，不用相对坐标或靶子位置。独立画布须只收到一对左键事件并命中一次。全部等尺寸则明确失败，不用超宽二次缩图补数。

公共接口只公开最终交付像素，不直接公开 WGC 中间缓冲。报告应注明测量层次，不可把配置项或推测的原始尺寸列为实测。
