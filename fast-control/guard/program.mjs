// 受控最短两步 PTC 程序生成器：只允许数据常量 JSON 注入，绝不拼接调用方脚本/提示词。
import { KNOWN_ERROR_CODES, BUSY_CODES } from './policy.mjs'

export const PROGRAM_MARKERS = Object.freeze({ preflight: 'GUARD05_PREFLIGHT=', main: 'GUARD05_RESULT=' })

export function buildPreflightProgram({ appHandle, windowId }) {
  const specJson = JSON.stringify({ appHandle, windowId })
  const codesJson = JSON.stringify(KNOWN_ERROR_CODES)
  const code = `
const SPEC = __SPEC_JSON__;
const KNOWN = __CODES_JSON__;
const out = { listed: false, stateOk: false, windowId: null, snapshotId: null, treeLength: 0, treeFingerprint: null, errorCode: null };
try {
  const lw = await tools.cua({ method: 'listWindows', params: { appHandle: SPEC.appHandle } });
  const arr = Array.isArray(lw) ? lw : (lw && Array.isArray(lw.windows) ? lw.windows : []);
  out.listed = arr.some(w => w && String(w.windowId) === SPEC.windowId);
  if (!out.listed) out.errorCode = 'TARGET_WINDOW_NOT_LISTED';
  else {
    const st = await tools.cua({ method: 'getState', params: { appHandle: SPEC.appHandle, windowId: SPEC.windowId, showDiff: false } });
    if (!st || String(st.windowId) !== SPEC.windowId || typeof st.snapshotId !== 'string' || !st.snapshotId) out.errorCode = 'OBSERVATION_MISMATCH';
    else {
      const tree = typeof st.tree === 'string' ? st.tree : JSON.stringify(st);
      let h = 0x811c9dc5;
      for (let i = 0; i < tree.length; i++) { h ^= tree.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
      out.stateOk = true; out.windowId = String(st.windowId); out.snapshotId = st.snapshotId;
      out.treeLength = tree.length; out.treeFingerprint = h.toString(16).padStart(8, '0');
    }
  }
} catch (e) {
  const m = String(e && e.message ? e.message : e);
  for (const c of KNOWN) if (m.includes(c)) { out.errorCode = c; break; }
  if (!out.errorCode) out.errorCode = 'PREFLIGHT_TOOL_ERROR';
}
const line = 'GUARD05_PREFLIGHT=' + JSON.stringify(out);
if (typeof inspect === 'function') inspect(line); else console.log(line);
`
  return code.replace('__SPEC_JSON__', () => specJson).replace('__CODES_JSON__', () => codesJson)
}

export function buildTwoStepProgram(spec) {
  const specJson = JSON.stringify({
    appHandle: spec.appHandle, windowId: spec.windowId, steps: spec.steps,
    waitBeforeSecond: spec.waitBeforeSecond, deadlineMs: spec.deadlineMs, busyRetry: spec.busyRetry,
  })
  const codesJson = JSON.stringify(KNOWN_ERROR_CODES)
  const busyJson = JSON.stringify(BUSY_CODES)
  const code = `
const SPEC = __SPEC_JSON__;
const KNOWN = __CODES_JSON__;
const BUSY = new Set(__BUSY_JSON__);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const taskStart = Date.now();
const obsLog = [];
const codeFrom = e => { const m = String(e && e.message ? e.message : e); for (const c of KNOWN) if (m.includes(c)) return c; if (/aborted|cancelled/i.test(m)) return 'ABORTED'; return 'UNKNOWN_ERROR'; };
const treeOf = s => (s && typeof s.tree === 'string' ? s.tree : '');
async function freshState() {
  const st = await tools.cua({ method: 'getState', params: { appHandle: SPEC.appHandle, windowId: SPEC.windowId, showDiff: false } });
  const at = Date.now();
  const tree = treeOf(st);
  const snap = st && typeof st.snapshotId === 'string' ? st.snapshotId : null;
  if (obsLog.length < 80) obsLog.push({ treeReadAt: at, snapshotId: snap, windowId: st && st.windowId != null ? String(st.windowId) : null, treeLength: tree.length });
  if (!st || String(st.windowId) !== SPEC.windowId || !snap) return { ok: false, code: 'OBSERVATION_MISMATCH', at };
  return { ok: true, tree, snapshotId: snap, at };
}
async function runStep(idx) {
  const step = SPEC.steps[idx];
  const rec = { step: idx + 1, method: step.method, attempts: [], verified: false, lastVerifiedStepCandidate: false, stoppedEarly: false, skippedBeforeDispatch: false };
  for (let a = 0; a <= SPEC.busyRetry.maxRetries; a++) {
    if (Date.now() - taskStart >= SPEC.deadlineMs) { rec.attempts.push({ attempt: a, intentAt: Date.now(), dispatched: false, errorCode: 'TASK_DEADLINE_EXCEEDED' }); rec.stoppedEarly = true; return rec; }
    let fresh;
    try { fresh = await freshState(); }
    catch (e) { const c = codeFrom(e); rec.attempts.push({ attempt: a, treeReadAt: Date.now(), dispatched: false, errorCode: c, stage: 'pre-observe' }); rec.stoppedEarly = true; return rec; }
    if (!fresh.ok) { rec.attempts.push({ attempt: a, treeReadAt: fresh.at, dispatched: false, errorCode: fresh.code, stage: 'pre-observe' }); rec.stoppedEarly = true; return rec; }
    if (step.params.elementId && !fresh.tree.includes('[' + step.params.elementId + ']')) {
      rec.attempts.push({ attempt: a, treeReadAt: fresh.at, intentAt: null, dispatched: false, errorCode: 'ELEMENT_NOT_IN_FRESH_OBSERVATION', elementVerifiedInTree: false });
      rec.staleObservationRefused = true; rec.stoppedEarly = true; return rec;
    }
    const params = Object.assign({}, step.params, { appHandle: SPEC.appHandle, windowId: SPEC.windowId });
    if (step.method === 'setValue' || step.method === 'invoke') params.snapshotId = fresh.snapshotId;
    const intentAt = Date.now();
    let res = null, errCode = null;
    let errMsg = null;
    try { res = await tools.cua({ method: step.method, params }); } catch (e) { errCode = codeFrom(e); errMsg = String(e && e.message ? e.message : e).slice(0, 240); }
    const replyAt = Date.now();
    if (errCode === null) {
      const dispatched = res && res.dispatched === false ? false : true;
      const fc = res && typeof res.foregroundChanged === 'boolean' ? res.foregroundChanged : null;
      rec.attempts.push({ attempt: a, treeReadAt: fresh.at, intentAt, replyAt, dispatched, foregroundChanged: fc, errorCode: null, snapshotId: fresh.snapshotId });
      if (!dispatched) { rec.stoppedEarly = true; return rec; }
      let verified = false, verifyCode = null;
      try { const post = await freshState(); verified = !step.verifyContains || post.tree.includes(step.verifyContains); }
      catch (e) { verifyCode = codeFrom(e); }
      rec.verified = verified; rec.lastVerifiedStepCandidate = verified && fc !== true; rec.verifyErrorCode = verifyCode;
      if (fc === true || !verified) { rec.stoppedEarly = true; return rec; }
      return rec;
    }
    const busy = BUSY.has(errCode);
    const unknownOutcome = errCode === 'NATIVE_TIMEOUT' || errCode === 'NATIVE_CANCELLED' || errCode === 'NATIVE_CLEANUP';
    rec.attempts.push({ attempt: a, treeReadAt: fresh.at, intentAt, replyAt, dispatched: unknownOutcome ? null : false, errorCode: errCode, errorMessage: errMsg, busy, unknownOutcome });
    if (busy && a < SPEC.busyRetry.maxRetries && Date.now() - taskStart < SPEC.deadlineMs) { await sleep(SPEC.busyRetry.delayMs); continue; }
    rec.stoppedEarly = true; return rec;
  }
  return rec;
}
const summary = { steps: [], wait: null, stopReason: null, treeReads: obsLog };
try {
  const r1 = await runStep(0);
  summary.steps.push(r1);
  if (r1.lastVerifiedStepCandidate && !r1.stoppedEarly) {
    if (SPEC.waitBeforeSecond) {
      const w0 = Date.now(); const wLimit = Math.min(w0 + SPEC.waitBeforeSecond.timeoutMs, taskStart + SPEC.deadlineMs);
      let polls = 0, satisfied = false, interruptedCode = null;
      while (Date.now() < wLimit && polls < 100) {
        polls++;
        try { const st = await freshState(); if (!st.ok) { interruptedCode = st.code; break; } if (st.tree.includes(SPEC.waitBeforeSecond.containsText)) { satisfied = true; break; } }
        catch (e) { interruptedCode = codeFrom(e); break; }
        const remain = wLimit - Date.now(); if (remain <= 0) break;
        await sleep(Math.min(SPEC.waitBeforeSecond.intervalMs, remain));
      }
      summary.wait = { polls, satisfied, interruptedCode, elapsedMs: Date.now() - w0, timeoutMs: SPEC.waitBeforeSecond.timeoutMs };
      if (!satisfied) summary.stopReason = interruptedCode || 'condition-timeout';
    }
    if (!summary.stopReason) { const r2 = await runStep(1); summary.steps.push(r2); }
    else summary.steps.push({ step: 2, method: SPEC.steps[1].method, attempts: [], verified: false, stoppedEarly: false, skippedBeforeDispatch: true });
  } else {
    const last = r1.attempts[r1.attempts.length - 1] || {};
    summary.steps.push({ step: 2, method: SPEC.steps[1].method, attempts: [], verified: false, stoppedEarly: false, skippedBeforeDispatch: true });
    if (last.errorCode) summary.stopReason = last.errorCode;
    else if (!r1.verified) summary.stopReason = 'verification-failed';
  }
  const r2 = summary.steps[1];
  if (r2 && r2.attempts.length && !summary.stopReason) {
    const last = r2.attempts[r2.attempts.length - 1];
    if (!r2.lastVerifiedStepCandidate) summary.stopReason = last.errorCode || (r2.verified ? 'foreground-changed' : 'verification-failed');
  }
} catch (fatal) { summary.stopReason = summary.stopReason || codeFrom(fatal); }
summary.treeReads = obsLog.slice(-80);
const line = 'GUARD05_RESULT=' + JSON.stringify(summary);
if (typeof inspect === 'function') inspect(line); else console.log(line);
`
  return code.replace('__SPEC_JSON__', () => specJson).replace('__CODES_JSON__', () => codesJson).replace('__BUSY_JSON__', () => busyJson)
}
