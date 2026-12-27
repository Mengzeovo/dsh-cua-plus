// Synthetic clocks, not recordings of either host. No imports from the judges.
const batchId = 'offline-031'
const version = 'fixture-v1'

export function exampleBatch() {
  return { batchId, version, runs: [exampleRun('A', true), exampleRun('B', false)] }
}

function exampleRun(taskId, handoff) {
  const events = []
  const emit = (at, kind, data) => events.push({ taskId, batchId, version, kind, at, ...data })
  const start = (at, phase, inputBytes) => emit(at, 'request.start', {
    requestId: phase, phase, role: phase === 'judge' ? 'aux' : 'main', source: 'fixture', inputBytes,
  })
  const end = (at, requestId, outputBytes) => emit(at, 'request.end', { requestId, outputBytes })
  const action = (at, kind, data, toolId = 'form') => emit(at, kind, {
    toolId, appHandle: 'app-X', windowId: '123', ...data,
  })
  const observe = (at, fields, outputBytes, toolId, receipt = null) =>
    action(at, 'observe', { fields: { ...fields }, receipt, outputBytes }, toolId)

  const number = `R031-01-${taskId}`
  const note = `N031-02-${taskId}`
  const title = `T031-03-${taskId}`
  const token = `OK-R031-${taskId}`
  const empty = { 编号: '', 备注: '', 标题: '' }
  const first = { ...empty, 编号: number }
  const second = { ...first, 备注: note }
  const third = { ...second, 标题: title }

  emit(handoff ? 100 : 1000, 'accepted')
  start(handoff ? 110 : 1005, 'plan', 100)
  if (handoff) emit(135, 'chunk', { requestId: 'plan' })
  end(handoff ? 150 : 1045, 'plan', 10)
  if (handoff) {
    emit(155, 'tool.start', { toolId: 'scan', requestId: 'plan', inputBytes: 5 })
    observe(160, empty, 100, 'scan')
    emit(175, 'tool.end', { toolId: 'scan', outputBytes: 50 })
    emit(180, 'tool.start', { toolId: 'probe', requestId: 'plan', inputBytes: 6 })
    observe(185, empty, 100, 'probe')
    start(190, 'judge', 20)
    emit(210, 'handoff', { toolId: 'probe' })
    emit(210, 'tool.end', { toolId: 'probe', outputBytes: 60 })
    start(215, 'replan', 120)
    end(220, 'judge', 2)
    end(240, 'replan', 12)
  }

  const t = handoff ? 245 : 1050
  emit(t, 'tool.start', { toolId: 'form', requestId: handoff ? 'replan' : 'plan', inputBytes: 7 })
  observe(t + 5, empty, 100)
  action(t + 10, 'write', { field: '编号', value: number })
  observe(t + 15, first, 110)
  action(t + 20, 'write', { field: '备注', value: note })
  observe(t + 25, second, 120)
  action(t + 30, 'write', { field: '标题', value: title })
  observe(t + 35, third, 130)
  action(t + 40, 'confirm', { button: '确认' })
  action(t + 55, 'receipt', { value: token })
  observe(t + (handoff ? 60 : 55), third, 140, 'form', token)
  emit(t + 85, 'tool.end', { toolId: 'form', outputBytes: 70 })
  start(handoff ? 340 : 1140, 'report', 140)
  end(handoff ? 375 : 1165, 'report', 14)
  emit(handoff ? 380 : 1170, 'answer', { requestId: 'report' })

  // Independent receiver: no event object or field snapshot is shared.
  const received = {
    fields: { ...third },
    writes: [
      { field: '编号', value: number },
      { field: '备注', value: note },
      { field: '标题', value: title },
    ],
    confirmations: ['确认'], atConfirmation: [{ ...third }], initialReceipt: null, receipt: token,
  }
  return { taskId, mode: 'fixture', events, received }
}

// Mutate separate copies of A; every case is a replacement run, never a new trial.
export function counterexamples() {
  const cases = {}
  function vary(name, change) {
    const [run] = exampleBatch().runs
    change(run)
    cases[name] = run
  }

  vary('missingPlan', run => {
    run.events = run.events.filter(e => e.requestId !== 'plan' || e.kind === 'tool.start')
    for (const event of run.events) if (event.requestId === 'plan') delete event.requestId
  })
  vary('missingReport', run => {
    run.events = run.events.filter(e => e.requestId !== 'report')
  })
  vary('missingAnswer', run => { run.events.pop() })
  vary('handoffOnly', run => {
    // The outstanding auxiliary call ends, but no new main request is recorded.
    run.events = run.events.filter(e => e.at <= 210 || e.requestId === 'judge')
    run.received = {
      fields: { 编号: '', 备注: '', 标题: '' }, writes: [], confirmations: [], atConfirmation: [],
      initialReceipt: null, receipt: null,
    }
  })

  vary('staleReceipt', ({ events, received }) => {
    received.initialReceipt = received.receipt
    for (const e of events) if (e.kind === 'observe') e.receipt = received.receipt
  })
  vary('missingReadback', ({ events }) => {
    const i = events.findIndex(e => e.kind === 'write' && e.field === '备注')
    events.splice(i + 1, 1)
  })
  vary('misorderedReadback', ({ events }) => {
    // Same counts, bytes and final state, but two reads before the first write and none after it.
    const i = events.findIndex(e => e.kind === 'write')
    const [write, read] = events.slice(i, i + 2)
    events.splice(i, 2, { ...read, at: write.at, fields: { ...events[i - 1].fields } }, { ...write, at: read.at })
  })
  vary('wrongAtConfirmation', ({ received }) => { received.atConfirmation[0].标题 = '' })
  vary('wrongButton', ({ received }) => { received.confirmations[0] = '确认副本' })
  vary('thirdDenied', run => stopAfterTwo(run, 'denied'))
  vary('cancelled', run => stopAfterTwo(run, 'cancel'))
  vary('unknownAfterConfirm', run => {
    run.events = run.events.filter(e => e.kind !== 'receipt')
    run.events.findLast(e => e.kind === 'observe').receipt = null
    run.received.receipt = null
  })
  vary('replayedAfterConfirm', ({ events, received }) => {
    // Even an eventual success token must not excuse a second set of writes and confirmation.
    const begin = events.findIndex(e => e.toolId === 'form' && e.kind === 'observe')
    const afterConfirm = events.findIndex(e => e.kind === 'confirm') + 1
    const replay = structuredClone(events.slice(begin, afterConfirm))
    replay.forEach((e, i) => { e.at = 290 + i })
    events.splice(afterConfirm, 0, ...replay)
    received.writes.push(...structuredClone(received.writes))
    received.confirmations.push('确认')
    received.atConfirmation.push({ ...received.fields })
  })
  return cases
}

function stopAfterTwo(run, kind) {
  const { events, received } = run
  const i = events.findIndex(e => e.kind === 'write' && e.field === '标题')
  const stop = { ...events[i], kind }
  delete stop.value
  if (kind === 'cancel') delete stop.field
  run.events = [...events.slice(0, i), stop, events.find(e => e.kind === 'tool.end' && e.toolId === 'form')]
  received.writes.pop()
  received.fields.标题 = ''
  received.confirmations = []
  received.atConfirmation = []
  received.receipt = null
}
