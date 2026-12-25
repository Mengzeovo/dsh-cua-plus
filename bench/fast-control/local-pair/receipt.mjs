// Only the current desktop provider's one-shot comparison. Not a guard05 or takeover verdict.
const phases = ['shown', 'armed', 'ready', 'received', 'observed', 'closed']
const counter = n => Number.isSafeInteger(n) && n >= 0

// Old 'touched' merged two callbacks. Never infer an actor, or use a later close to explain a stop.
export function stopCause(rows) {
  const stop = rows.find(row => row?.event === 'stopped')
  return stop ? stop.cause || 'unknown' : null
}

function cleanTrace(rows, length, expected = phases) {
  if (!Array.isArray(rows) || rows.length !== length) return false
  for (const [i, r] of rows.entries()) {
    if (r?.event !== expected[i] || r.cause !== '' || !counter(r.ms) || !counter(r.samples)) return false
    if (r.lost !== false || r.touched !== false || r.exact !== (i >= 3) || r.writes !== Number(i >= 3)) return false
    if (r.bActivations !== 0 || r.bActivationMs !== null || r.bForeground !== null || r.bMouseMs !== null) return false
    // WM_GETOBJECT can come from the OS. It gives timing, not the identity of a reader.
    if (r.firstBQueryMs !== null && (!counter(r.firstBQueryMs) || r.firstBQueryMs > r.ms)) return false
    if (i) {
      const prev = rows[i - 1]
      if (r.ms < prev.ms || r.samples < prev.samples) return false
      if (prev.firstBQueryMs !== null && r.firstBQueryMs !== prev.firstBQueryMs) return false
    }
  }
  return rows[0].samples === 0 && rows[1].samples === 0 && rows[1].ms - rows[0].ms <= 120000 &&
    rows[2].ms - rows[1].ms >= 550 && rows[2].ms - rows[1].ms <= 60000 && rows[2].samples >= 4
}

// Check the current run's own log before enumerating windows or reading B. This is not permission to write.
export function canObserveB(rows) {
  return cleanTrace(rows, 3)
}

export function assess(rows, action) {
  if (!cleanTrace(rows, phases.length)) return 'unverified'
  if (action?.dispatched !== true || action.foregroundChanged !== false || action.readBack !== true) return 'unverified'
  if (rows[4].ms - rows[3].ms < 1300 || rows[4].samples - rows[3].samples < 3) return 'unverified'
  return 'single-write-observed'
}

// Separate verdict for the user-started in-process backend trial. No claim about the installed provider.
export function assessCandidate(rows, audit, image) {
  if (!cleanTrace(rows, phases.length) || !Array.isArray(audit) || audit.length !== 6 ||
      typeof image !== 'string' || !/^[0-9A-F]{64}$/.test(image)) return 'unverified'
  const steps = ['read-start', 'empty-edit-verified', 'write-check', 'set-value-enter', 'returned', 'read-back-verified']
  for (const [i, line] of audit.entries()) {
    const before = i < 4
    const lo = before ? rows[2] : rows[3], hi = before ? rows[3] : rows[4]
    if (line?.step !== steps[i] || line.image !== image || line.foregroundA !== true ||
        typeof line.autoFocusBefore !== 'boolean' || line.autoFocusBefore !== audit[0].autoFocusBefore || line.autoFocus !== false ||
        line.activations !== 0 || line.mouse !== false || line.phase !== lo.event || line.writes !== lo.writes ||
        !counter(line.ms) || !counter(line.samples) || line.ms < lo.ms || line.ms > hi.ms ||
        line.samples < lo.samples || line.samples > hi.samples ||
        (i && (line.ms < audit[i - 1].ms || line.samples < audit[i - 1].samples))) return 'unverified'
  }
  if (audit[2].ms - audit[1].ms < 350 || audit[2].samples - audit[1].samples < 3 ||
      rows[4].ms - rows[3].ms < 1300 || rows[4].samples - rows[3].samples < 3) return 'unverified'
  return 'candidate-self-test-observed'
}

// One extra independent Click on the local receipt button, not a click on another application.
export function assessLocalConfirmation(rows, audit, image) {
  const path = ['shown', 'armed', 'ready', 'received', 'confirmed', 'observed', 'closed']
  if (!cleanTrace(rows, path.length, path) || !Array.isArray(audit) || audit.length !== 9) return 'unverified'
  if (assessCandidate(rows.filter((_, i) => i !== 4), audit.slice(0, 6), image) !== 'candidate-self-test-observed') return 'unverified'
  const click = rows[4], end = rows[5]
  if (end.ms - click.ms < 1300 || end.samples - click.samples < 3 ||
      rows.some((r, i) => r.confirmations !== Number(i >= 4)) || audit.slice(0, 6).some(a => a.confirmations !== 0) ||
      audit[6]?.ms > click.ms || audit[8]?.ms < click.ms) return 'unverified'
  const message = audit[6]?.step === 'bm-click-enter'
  const steps = message ? ['bm-click-enter', 'bm-click-returned', 'click-verified']
    : ['invoke-enter', 'invoke-returned', 'click-verified']
  for (let i = 6; i < audit.length; i++) {
    const a = audit[i], prev = audit[i - 1]
    if (!a || a.step !== steps[i - 6] || a.image !== image || a.foregroundA !== true || a.autoFocus !== false ||
        a.autoFocusBefore !== audit[0].autoFocusBefore || a.activations !== 0 || a.mouse !== false || a.writes !== 1 ||
        !counter(a.ms) || !counter(a.samples) || a.ms < prev.ms || a.ms > end.ms || a.samples < prev.samples ||
        a.samples > end.samples || ![0, 1].includes(a.confirmations) || a.phase !== (a.confirmations ? 'confirmed' : 'received') ||
        (a.confirmations ? a.ms < click.ms : a.ms > click.ms)) return 'unverified'
  }
  if (audit[6].confirmations !== 0 || audit[8].confirmations !== 1) return 'unverified'
  if (!message) {
    return rows.some(r => 'buttonMessages' in r) ? 'unverified' : 'local-confirmation-observed'
  }
  // Only the synchronous WinForms path: the event must be inside the message, before return.
  const received = click.buttonMessageMs
  if (!counter(received) || received < audit[6].ms || received > click.ms || audit[7].confirmations !== 1 ||
      audit[7].pointerUnchanged !== true || audit[6].samples > click.samples || audit[7].samples < click.samples ||
      rows.some((r, i) => r.buttonMessages !== Number(i >= 4) || r.buttonMessageMs !== (i >= 4 ? received : null) ||
        r.clickInMessage !== (i >= 4) || r.buttonFocusMs !== null || r.buttonDownMs !== null || r.buttonUpMs !== null)) {
    return 'unverified'
  }
  return 'local-button-message-observed'
}
