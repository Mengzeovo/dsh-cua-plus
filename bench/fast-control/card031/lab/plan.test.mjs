import assert from 'node:assert/strict'
import test from 'node:test'
import { win32 } from 'node:path'
import {
  OUTER_SIGNAL_MS, TASK_ORDER, DSH_ASAR_SHA256,
  validateBatchId, createTaskPlan, buildTaskConfig, assertCommonFiles,
} from './plan.mjs'
import { createCardElicitMatcher } from './elicit.mjs'

const doctor = { machine: 'DSH-CUA-WIN11', feature: 'doctor', ready: true,
  desktop: { sessionFlags: 1, locked: false, logonUI: false, idleMs: 2100 },
  session: { vm: 'VMware', sid: 7, shell: true, busy: [] } }
const hex = n => String(n).repeat(64).slice(0, 64)

test('four authorized cold tasks run in fixed serial order S->P clear, P->S delayed, once each, 45s outer', () => {
  assert.equal(OUTER_SIGNAL_MS, 45000)
  assert.equal(DSH_ASAR_SHA256, 'b641e38981f3dd26b1bc872d364df14f9958c06f31cde0dd9c8165cdb5108b29')
  assert.deepEqual(TASK_ORDER, [
    { scenario: 'clear', side: 'S' }, { scenario: 'clear', side: 'P' },
    { scenario: 'delayed', side: 'P' }, { scenario: 'delayed', side: 'S' },
  ])
  assert.throws(() => validateBatchId('bad id!'))
  assert.throws(() => validateBatchId(''))
  validateBatchId('batch-031')
  const tasks = createTaskPlan({ batchId: 'batch-031', revision: 'a'.repeat(40), guestBaseDir: 'C:\\LabBase' })
  assert.equal(tasks.length, 4)
  assert.deepEqual(tasks.map(t => [t.scenario, t.side]), [
    ['clear', 'S'], ['clear', 'P'], ['delayed', 'P'], ['delayed', 'S'],
  ])
  assert.equal(new Set(tasks.map(t => t.taskId)).size, 4)
  assert.equal(new Set(tasks.map(t => t.root)).size, 4)
  for (const t of tasks) {
    assert.equal(win32.basename(t.root), 'card031-' + t.taskId)
    assert.match(t.taskId, /^[a-zA-Z0-9_-]{1,64}$/)
    assert.equal(t.home, win32.join(t.root, 'home'))
    assert.equal(t.signalTimeoutMs, 45000)
  }
  assert.throws(() => createTaskPlan({ batchId: 'b-1', revision: 'HEAD', guestBaseDir: 'C:\\LabBase' }))
  assert.throws(() => createTaskPlan({ batchId: 'b-1', revision: 'a'.repeat(40), guestBaseDir: 'relative' }))
})

test('task config never embeds launch, pins carry batchId, signal fixed 45s and doctor validated', () => {
  const [task] = createTaskPlan({ batchId: 'batch-031', revision: 'a'.repeat(40), guestBaseDir: 'C:\\LabBase' })
  const files = { archive: hex(1), target: hex(2), electronExe: hex(3), asar: DSH_ASAR_SHA256,
    exe: hex(4), js: hex(5), protocol: hex(6), patch: null }
  const pins = { root: task.root, side: task.side, revision: task.revision, batchId: task.batchId, files }
  const cfg = buildTaskConfig(task, { pins, doctor })
  const active = { ...doctor, desktop: { ...doctor.desktop, idleMs: 0 } }
  assert.equal(buildTaskConfig(task, { pins, doctor: active }).doctor.desktop.idleMs, 0)
  assert.equal(cfg.signalTimeoutMs, 45000)
  assert.equal(cfg.pins.batchId, 'batch-031')
  assert.equal('launch' in cfg, false)
  assert.equal(cfg.resultPath, win32.join(task.root, 'host-result.json'))
  assert.equal(cfg.launchPath, win32.join(task.root, 'host-launch.json'))
  assert.throws(() => buildTaskConfig(task, { pins: { ...pins, batchId: 'other' }, doctor }))
  assert.throws(() => buildTaskConfig(task, { pins, doctor: { ...doctor, ready: false } }))
  assert.throws(() => assertCommonFiles({ ...files, asar: hex(9) }))
})

const cardExe = 'C:\\Lab\\card031-c031-b-1\\Card031.exe'
const launch = { taskId: 'c031-b-1', scenario: 'delayed', pid: 4321, start: '640123456789', windowId: '882211' }
const question = 'Allow computer use to launch if needed, read, capture, and control Card031?'
const form = (q = question, choices = ['Allow for this session', 'Deny'], extra = {}) => ({
  mode: 'form', message: q + '\n\nOnce allowed, the agent can view and operate this app for this session.', ...extra,
  requestedSchema: { type: 'object', properties: { decision: { type: 'string', title: 'Decision', enum: choices } }, required: ['decision'] },
})
const goodSample = [{ pid: launch.pid, path: cardExe, start: launch.start, sessionId: 7, title: 'Card031-c031-b-1' }]

function makeMatcher(overrides = {}) {
  return createCardElicitMatcher({ launch, cardExe, taskId: launch.taskId, sid: 7,
    preLaunchFixtures: [], liveSample: () => goodSample, ...overrides })
}

test('strict Card031 session elicitation accepts exact question once and Allow for this session only', async () => {
  const m = makeMatcher()
  const ok = await m.answer(form())
  assert.deepEqual(ok, { action: 'accept', content: { decision: 'Allow for this session' } })
  assert.equal(m.audit[0].allowed, true)
  assert.equal(m.audit.length, 1)
  assert.deepEqual(await m.answer(form()), { action: 'decline' }, 'replay refused')
  const persisted = form(question, ['Allow for this session', 'Deny', 'Always allow', 'Always deny'])
  persisted.message = question + '\n\nOnce allowed, the agent can view and operate this app. You can manage app permissions anytime in plugin settings.'
  assert.deepEqual(await makeMatcher().answer(persisted), { action: 'accept', content: { decision: 'Allow for this session' } })
})

test('elicit refuses broad/wrong app names, system input, Always-only options, schema drift and extra fields', async () => {
  const bads = [
    form('Allow computer use to launch if needed, read, capture, and control Card031-evil?'),
    form('Allow computer use to launch if needed, read, capture, and control Other?'),
    form('Allow system input?'),
    form('Allow computer use to launch if needed, read, capture, and control card031?'),
    form(question, ['Always allow', 'Deny']),
    form(question, ['Allow system input for this session', 'Deny']),
    form(question, undefined, { mode: 'url' }),
    form(question, undefined, { hint: cardExe }),
    { mode: 'form', message: question + '\n\nOnce allowed, the agent can view and operate this app for this session.\nextra',
      requestedSchema: form().requestedSchema },
    { mode: 'form', message: form().message, requestedSchema: { type: 'object', required: ['decision', 'x'],
      properties: { decision: { type: 'string', enum: ['Allow for this session', 'Deny'] }, x: { type: 'string' } } } },
    null, 'string', undefined,
  ]
  for (const bad of bads) assert.deepEqual(await makeMatcher().answer(bad), { action: 'decline' })
})

test('elicit binds to pre-launch zero fixture proof and live PID/path/start/session identity', async () => {
  assert.equal((await makeMatcher({ preLaunchFixtures: [{ pid: 99, path: cardExe }] }).answer(form())).action, 'decline')
  for (const live of [
    [], [{ ...goodSample[0], pid: 4322 }], [{ ...goodSample[0], path: 'C:\\other\\Card031.exe' }],
    [{ ...goodSample[0], start: '640999999999' }], [{ ...goodSample[0], sessionId: 8 }],
    [goodSample[0], { ...goodSample[0], pid: 4322 }],
  ]) assert.equal((await makeMatcher({ liveSample: () => live }).answer(form())).action, 'decline')
  assert.equal((await makeMatcher({ liveSample: () => { throw new Error('WMI fail') } }).answer(form())).action, 'decline')
})
