// v0.3.0 03 工单：T1–T8 场景目录与双窗口拓扑目录（纯数据，区分受控窗口接缝与宿主/模型层）。
export const TOPOLOGIES = {
  'cross-app-native': {
    id: 'cross-app-native', description: '不同应用：用户窗口 A 与目标 B 为不同可执行文件路径与进程',
    targetKind: 'native', sameApp: false, sameWindowId: false, aExeName: 'dsh-cua-fixture-a.exe', bExeName: 'dsh-cua-fixture.exe',
  },
  'same-app-sibling': {
    id: 'same-app-sibling', description: '同应用两个独立顶层窗口：相同可执行文件启动的两个实例（HWND/windowId 不同）',
    targetKind: 'native', sameApp: true, sameWindowId: false, aExeName: 'dsh-cua-fixture.exe', bExeName: 'dsh-cua-fixture.exe',
  },
  'browser-two-windows': {
    id: 'browser-two-windows', description: '同一浏览器两个独立应用窗口（--app= 独立窗口，两个不同顶层 HWND/windowId）',
    targetKind: 'browser', sameApp: true, sameWindowId: false,
  },
  'browser-two-tabs': {
    id: 'browser-two-tabs', description: '同一浏览器同一顶层窗口内的两个标签（共享 windowId，反例拓扑，禁止宣称隔离）',
    targetKind: 'browser', sameApp: true, sameWindowId: true,
  },
}

const s = (id, variant, extra) => ({
  id, variant, mode: 'any', interference: 'none',
  coveredAtControlledWindowSeam: true, isolationClaimAllowed: true, requiresHumanLicense: false,
  ...extra,
})

export const SCENARIOS = [
  s('T1', 'unattended', { mode: 'unattended', description: 'T1 无人操作：只任务自己操作 B，核对虚假提醒/停顿/自行切前台' }),
  s('T1', 'browser-windows', { topologyKind: 'browser-two-windows', interference: 'none', description: 'T1 浏览器两个独立顶层窗口对照（--app= 独立 HWND/windowId）' }),
  s('T1', 'other-mode-control', { topologyKind: 'same-app-sibling', mode: 'any', interference: 'none', description: 'T1 同应用两个独立顶层窗口（同可执行文件、不同 HWND/windowId）无外部活动对照轮' }),
  s('T2', 'a-click', { interference: 'a-click', description: 'T2 只在 A 点击（A 为真实输入者；人机模式须另获人机许可）' }),
  s('T3', 'a-type', { interference: 'a-type', description: 'T3 只在 A 键入（后台窗口消息打字与全局输入静默交叉核对）' }),
  s('T4', 'a-scroll', { interference: 'a-scroll', description: 'T4 只在 A 滚动' }),
  s('T5', 'between-actions', { interference: 'touch-B', description: 'T5 两次动作之间（一批内 pause 窗口）介入 B' }),
  s('T5', 'between-click', { interference: 'touch-B', description: 'T5 批内两步之间介入 B，第二步用窗口消息 click 对照 setValue' }),
  s('T5', 'while-waiting-control', { interference: 'touch-B', description: 'T5 等待延迟控件 lateB 出现时介入 B，随后 invoke 找到的按钮' }),
  s('T5', 'model-in-flight', { interference: 'touch-B', coveredAtControlledWindowSeam: false, description: 'T5 快速模型请求在途时介入：需宿主真实模型调用层，留 05/09' }),
  s('T6', 'dialog-only', { interference: 'dialog-only', description: 'T6 对照一：B 的归属对话框仅出现，无用户触碰' }),
  s('T6', 'dialog-touch', { interference: 'touch-dialog', requiresHumanLicense: false, description: 'T6 对照二：用户/外部输入落到 B 的归属对话框（ownerHwnd=B）' }),
  s('T6', 'unrelated-popup', { interference: 'touch-unrelated', description: 'T6 对照三：用户操作同进程无关顶层窗口（ownerHwnd≠B），验证不按 PID 误判' }),
  s('T7', 'tabs', { topologyKind: 'browser-two-tabs', isolationClaimAllowed: false, interference: 'none', description: 'T7 同一窗口不同标签反例：拒绝宣称窗口隔离' }),
  s('T8', 'revoke', { interference: 'revoke', coveredAtControlledWindowSeam: false, description: '应用授权撤销属宿主 CuaPermissionStore/ApplicationAccess 层，cua-mcp 不冒充覆盖' }),
  s('T8', 'cancel', { interference: 'cancel', description: '取消在途/排队请求：晚到回复与后续业务输入失效（宿主/MCP 取消接缝）' }),
  s('T8', 'disconnect', { interference: 'disconnect', description: '断连后旧引用与后续调用不得继续投递业务输入' }),
  s('T8', 'rebuild', { interference: 'rebuild', description: '目标控件重建后旧控件标识不得盲目沿用' }),
  s('T8', 'stale-observation', { interference: 'stale-observation', description: '观测过期后沿用旧 snapshot/elementId 的拒绝与重观察' }),
  s('T8', 'foreground-change', { interference: 'foreground-change', description: '前台变化轨迹：区分用户切换与 Agent 主动抢前台' }),
  s('T8', 'foreground-unknown', { interference: 'foreground-unknown', description: 'foregroundChanged=null/缺字段或前台不明时的停发与重观察' }),
  s('T8', 'input-busy', { interference: 'input-busy', requiresHumanLicense: true, description: '全局输入繁忙（只能由真人硬件输入造成 USER_ACTIVE；严禁模拟输入）' }),
  s('T8', 'other-agent', { mode: 'dual-agent', interference: 'agent-touch-B', description: '另一 Agent 连接介入 B：source=agent 与 peer 动作核对，不冒充人类输入' }),
]

export function scenarioByKey(id, variant) {
  const found = SCENARIOS.find(s => s.id === id && s.variant === variant)
  if (!found) throw new Error('未登记的场景变体: ' + id + '/' + variant)
  return found
}
export function topologyById(id) { return TOPOLOGIES[id] ?? null }