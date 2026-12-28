// Shared deterministic form scenarios for roundtrip031 tests and measurement. Synthetic only, zero model.
export function denseTree(values, receipt, extra = '') {
  const lines = ['- [1/1] Window "App"']
  lines.push('  - [1/11] Edit valueWritable=true "编号" = ' + JSON.stringify(values['编号']))
  lines.push('  - [1/12] Edit valueWritable=true "备注" = ' + JSON.stringify(values['备注']))
  lines.push('  - [1/13] Edit valueWritable=true "标题" = ' + JSON.stringify(values['标题']))
  lines.push('  - [1/30] Button "确认"')
  lines.push('  - [1/25] Text ' + JSON.stringify(receipt || 'ready'))
  if (extra) lines.push(extra)
  for (let i = 0; i < 60; i++) lines.push('  - [2/' + i + '] Edit valueWritable=true "OtherEdit' + i + '" = ""')
  for (let i = 0; i < 40; i++) lines.push('  - [3/' + i + '] Button "OtherBtn' + i + '"')
  for (let i = 0; i < 90; i++) lines.push('  - [4/' + i + '] Pane "Pane' + i + '"')
  return lines.join('\n')
}

export const SCENARIO_KINDS = ['dense-3', 'dense-1', 'ambiguous-normalized', 'guard-stopped-after-write', 'version-label', 'unsafe-label']

export function makeScenario(kind, id) {
  const values = { '编号': '', '备注': '', '标题': '' }
  let receipt = '', snap = 0, writes = 0, guardStopped = false
  const events = [{ kind: 'arm', windowId: '12345', actorKind: 'task-self' }]
  const confirmations = []
  const counts = { arm: 0, status: 0, disarm: 0, cancel: 0, getState: 0, setValue: 0, invoke: 0 }
  const lease = { guardId: 'guard-' + id, appHandle: 'app-1', windowId: '12345', active: true, stopped: false, baselineForegroundRoot: 99 }
  const bridge = {
    arm() { counts.arm++; return { ...lease } },
    status() {
      counts.status++
      if (kind === 'guard-stopped-after-write' && writes === 1) guardStopped = true
      return { ...lease, active: !guardStopped, stopped: guardStopped, events }
    },
    cancel() { counts.cancel++; return { ...lease, stopped: true } },
    disarm() { counts.disarm++; return { ...lease, active: false, stopped: false } },
  }
  const receive = (method, params) => {
    counts[method] = (counts[method] || 0) + 1
    if (method === 'getState') {
      const extra = kind === 'ambiguous-normalized' ? '  - [9/99] Edit valueWritable=true "编号 " = ""' :
        kind === 'unsafe-label' ? '  - [9/97] Edit valueWritable=true "删除" = ""' :
        kind === 'version-label' ? '  - [9/98] Edit valueWritable=true "v2" = ""' : ''
      return { appHandle: 'app-1', windowId: '12345', truncated: false, hasUnreadableElements: false,
        snapshotId: 'snap-' + (++snap), tree: denseTree(values, receipt, extra),
        windows: [{ windowId: '12345', title: 'App', isOnScreen: true }] }
    }
    writes++
    events.push(
      { kind: 'request-bound', windowId: '12345', actorKind: 'task-self' },
      { kind: 'write-check', windowId: '12345', actorKind: 'task-self', detail: method === 'setValue' ? 'before-setValue' : 'before-invoke' },
      { kind: 'self-dispatch', windowId: '12345', actorKind: 'task-self' },
    )
    if (method === 'setValue') {
      const label = params.elementId === '1/11' ? '编号' : params.elementId === '1/12' ? '备注' : params.elementId === '1/13' ? '标题' : null
      if (label) values[label] = params.value
    } else if (method === 'invoke') {
      confirmations.push('确认')
      receipt = 'OK-031'
    }
    return { dispatched: true, foregroundChanged: false }
  }
  const taskArgs = { enabled: true, taskId: 'task-' + id, appHandle: 'app-1', windowId: '12345', field: '编号', value: 'R031-01', confirm: '确认', receipt: 'OK-031', timeoutMs: 10000 }
  if (kind !== 'dense-1') taskArgs.extraFields = [{ field: '备注', value: 'N031-02' }, { field: '标题', value: 'T031-03' }]
  return { bridge, taskArgs, receive, counts, events, confirmations, values, get receipt() { return receipt } }
}

export function createLocalRunner(createFormRunner, kind, seq) {
  const s = makeScenario(kind, seq)
  const runner = createFormRunner({ bridge: s.bridge, bind: () => (method, params) => Promise.resolve(s.receive(method, params)) })
  const controller = new AbortController()
  return { s, run: () => runner(s.taskArgs, { agent: { id: 'agent-' + seq }, signal: controller.signal }) }
}