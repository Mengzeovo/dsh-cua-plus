// Read-only pairing of two archived verify031 reports, not a driver or a live measurement.
import { readFileSync } from 'node:fs'
import { isDeepStrictEqual as same } from 'node:util'
import { checkFocusPrefix, checkFocusState, focusValue } from '../lab/focus-verdict.mjs'
import { shellBaseline } from '../lab/prepared-a.mjs'
import { tokenHash } from '../interference/lab-unattended/t1-guard.mjs'
import { verifyForm } from '../verify031/receipt.mjs'

// v031/stock-speed: verify031/verify.mjs (driver) and stock-speed/frozen.mjs (package).
const driver = 'fd0edb644eceef765eab586d95fb62fdde07f9b1'
const frozen = '7a99a8c49cffb62a5b114cb143b76517fbd355af'
const tgz = 'a47c1b76282b610fc226aaffc1723fee607ab4bfa4bc71c8402198fc032ee979'
const rc4 = '0.3.0-rc.4'

function matchesVersion({ scope, revision, variant, runtime, build, guest }) {
  if (scope !== 'model-free-single-operation' || revision !== driver || guest?.revision !== driver ||
      runtime?.dsh !== rc4 || runtime.provider !== rc4 || !same(guest.build, build)) return false
  const backend = guest.form?.request?.backendRevision
  if (variant === 'stock') return backend === null && build === undefined && guest.launch?.patch === null
  return variant === 'frozen' && backend === frozen && build?.backendRevision === frozen &&
    build.driverRevision === driver && build.inputs?.tgz === tgz && Boolean(guest.launch?.patch)
}

const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value)

function sameTrial(report) {
  const { guest, runtime, target, archive, id } = report
  return typeof id === 'string' && /^rc4-[a-f0-9]{8}-[a-f0-9]{4}$/.test(id) && guest.machine === 'DSH-CUA-WIN11' &&
    runtime.name === '@deepseek-ai/dsh' && Boolean(runtime.electron) &&
    [target, archive, runtime.js, runtime.exe, runtime.electronExe, runtime.asar].every(digest) &&
    ['id', 'feature', 'variant', 'target', 'archive', 'runtime'].every(k => same(guest[k], report[k])) &&
    guest.form.request.archive === archive && guest.form.request.id === id
}

function cleaned({ hostCleaned, cleanup, cleanupError, id, guest }) {
  return guest.ok === true && !guest.error && hostCleaned === true && !cleanupError && cleanup?.cleaned === true &&
    cleanup.id === id && same(cleanup.remaining, []) && Array.isArray(cleanup.before) && cleanup.before.length === 3 &&
    cleanup.before.every(digest) && same(cleanup.before, cleanup.after)
}

function validTiming({ timing, guest: { form } }) {
  if (!timing || !same(timing, form.timing)) return false
  const { operationMs, guestEnvelopeMs, started, ended } = timing
  const clock = [form.request.issuedAt, started, form.task?.started, form.task?.ended, ended]
  return Number.isFinite(operationMs) && operationMs > 0 && Number.isFinite(guestEnvelopeMs) &&
    guestEnvelopeMs >= operationMs && clock.every((t, i) => Number.isSafeInteger(t) && t > 0 && (!i || t >= clock[i - 1]))
}

// Only the stock driver allows a direct UIA Click. Never reinterpret this as a Plus BM_CLICK.
function stockReceipts(id, { windows, baseline }, streams) {
  const { A, B } = streams
  if (B.find(e => e.via === 'Click')?.buttonTrace?.messages !== 0) {
    return checkFocusPrefix(id, windows, streams, 2, undefined, baseline, false, true, true).received
  }
  const idle = { messages: 0, sent: false, enteredAt: null, inMessage: false, pointerSame: null,
    focus: false, down: false, up: false }
  const [ready] = B
  const target = windows.B
  if (!same(shellBaseline(id, windows.A, A), baseline) || target.title !== 'D5B ' + id ||
      ready.via !== 'Shown' || ready.field !== 'ready' || ready.hwnd !== target.hwnd || ready.tick <= baseline.tick ||
      target.pid === windows.A.pid || target.pid === baseline.shellPid) return []
  const received = []
  let pulse
  for (const [i, e] of B.entries()) {
    if (e.seq !== i + 1 || e.role !== 'B' || e.pid !== target.pid || e.windowHwnd !== target.hwnd ||
        e.title !== target.title || e.controlHwnd !== ready.controlHwnd || e.buttonHwnd !== ready.buttonHwnd ||
        !same(e.buttonTrace, idle) || e.shellHwnd !== baseline.shellHwnd || e.foregroundHwnd !== baseline.shellHwnd ||
        e.foregroundPid !== baseline.shellPid || !Number.isSafeInteger(e.wall) || !Number.isSafeInteger(e.tick) ||
        (i && e.tick < B[i - 1].tick) || e.tick - (pulse ?? ready).tick >= 1500) return []
    if (!i) continue
    if (e.via === 'Sample' && e.field === 'pulse' && e.hwnd === target.hwnd) pulse = e
    else received.push(e)
  }
  const [edit, click] = received
  const value = focusValue(id)
  if (received.length !== 2 || !pulse || edit.via !== 'TextChanged' || edit.field !== 'textB' ||
      edit.hwnd !== ready.controlHwnd || edit.valueHash !== tokenHash(value) || edit.valueLen !== value.length ||
      click.via !== 'Click' || click.field !== 'submitB' || click.hwnd !== ready.buttonHwnd || click.value !== '1') return []
  return received
}

function hasReceipt({ id, guest: { form, verdict }, variant, feature, verdict: hostVerdict }) {
  if (!same(verdict, hostVerdict) || verdict?.verified !== true || verdict.modelCalls !== 0 ||
      verdict.writesA !== 0 || verdict.writesB !== 1 || verdict.clicksB !== 1 || form.closed !== true ||
      form.setup?.status !== 'ready' || !same(form.setup.baseline, form.request.baseline)) return false
  try {
    if (variant === 'frozen') return same(verifyForm(feature, id, form), verdict)
    const { request, streams, task, before, after } = form
    const received = stockReceipts(id, request, streams)
    if (received.length !== 2) return false
    const settled = e => e.via === 'Sample' && e.tick - received[1].tick >= 1300 && e.wall > task.ended
    if (!streams.A.some(settled) || !streams.B.some(settled)) return false
    if (feature === 'delayed' && (task.fieldSeen[0] !== false || received[0].nameReady !== true)) return false
    const value = focusValue(id)
    const targets = checkFocusState(before, form, '', true)
    const count = tree => tree.split(/\r?\n/).filter(line => line.includes(`] Text "ok-${value}" `)).length
    if (task.id !== id || task.error || task.appHandle !== request.appHandle || task.windowId !== request.windows.B.windowId ||
        !same(task.fieldSeen.slice(-3), [true, true, true]) || task.actions.length !== 2) return false
    for (const [i, a] of task.actions.entries()) {
      if (a.method !== (i ? 'invoke' : 'setValue') || a.elementId !== targets[i] || a.result.dispatched !== true ||
          a.result.foregroundChanged !== false || a.intentAt < (i ? task.actions[0].replyAt : task.started) ||
          !(a.intentAt <= a.replyAt && a.replyAt <= task.ended && received[i].wall >= a.intentAt &&
            received[i].wall <= (i ? task.ended : task.actions[1].intentAt))) return false
    }
    const state = tree => ({ A: after.A, B: { ...task, title: request.windows.B.title, tree } })
    return count(task.middle) === 0 && count(task.observed) === 1 &&
      same(checkFocusState(state(task.middle), form, value, true), targets) &&
      same(checkFocusState(state(task.observed), form, value, true), targets) &&
      same(checkFocusState(after, form, value, true), targets) && count(before.B.tree) === 0 && count(after.B.tree) === 1
  } catch {
    // Rejected offline replay; never forward raw receipt content or an assertion with window data.
    return false
  }
}

export function analyzeStockPair(attempts) {
  const reasons = new Set()
  if (!Array.isArray(attempts)) {
    reasons.add('invalid-input')
    attempts = []
  }
  const reports = attempts.map(row => row?.report)
  for (const variant of ['stock', 'frozen']) {
    if (!reports.some(r => r?.variant === variant)) reasons.add('missing-' + variant)
  }
  if (reports.some(r => !['form', 'delayed'].includes(r?.feature))) reasons.add('not-operation')
  if (attempts.length !== 2) reasons.add('pair-size')
  const [a, b] = reports
  if (a && b && (a.id === b.id || a.feature !== b.feature || a.target !== b.target || !same(a.runtime, b.runtime))) {
    reasons.add('unmatched')
  }
  for (const row of attempts) {
    const { exitCode, report } = row ?? {}
    if (!['stock', 'frozen'].includes(report?.variant)) {
      reasons.add('invalid-input')
    } else if (report.shellReady === false || (typeof report.error === 'string' && /shell baseline not ready/.test(report.error))) {
      reasons.add(report.variant + ':environment')
    } else if (exitCode !== 0 || report?.ok !== true || report.error) {
      reasons.add(report?.variant + ':failed')
    } else if (!matchesVersion(report)) {
      reasons.add(report.variant + ':wrong-version')
    } else if (!sameTrial(report)) {
      reasons.add(report.variant + ':identity')
    } else if (!cleaned(report)) {
      reasons.add(report.variant + ':cleanup-or-guest')
    } else if (!validTiming(report)) {
      reasons.add(report.variant + ':timing')
    } else if (!hasReceipt(report)) {
      reasons.add(report.variant + ':receipt')
    }
  }
  const comparable = !reasons.size
  const operationMs = comparable ? Object.fromEntries(reports.map(r => [r.variant, r.timing.operationMs])) : null
  return { scope: 'legacy/model-free-single-operation', attempts: reports.length, comparable,
    reasons: [...reasons], operationMs, fullTaskSpeedup: null }
}

// node stock.mjs EXIT_CODE REPORT.json [EXIT_CODE REPORT.json]; missing sides stay missing.
// Exit 0 means the analysis ran. Check comparable and reasons before using any timing.
if (import.meta.main) {
  const args = process.argv.slice(2)
  const attempts = []
  for (let i = 0; i < args.length; i += 2) {
    try {
      const exitCode = /^\d+$/.test(args[i]) ? Number(args[i]) : null
      const report = JSON.parse(readFileSync(args[i + 1], 'utf8'))
      attempts.push({ exitCode, report })
    } catch {
      attempts.push(null)
    }
  }
  console.log(JSON.stringify(analyzeStockPair(attempts)))
}
