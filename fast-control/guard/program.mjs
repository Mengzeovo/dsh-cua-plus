// 受控最短两步 PTC 程序生成器：只允许数据常量 JSON 注入，共享 policy.mjs 的分类与节点解析函数源码，避免双实现漂移。
import { KNOWN_ERROR_CODES, BUSY_CODES, extractErrorCode, classifyToolFailure, readNodeValue } from './policy.mjs'

export const PROGRAM_MARKERS = Object.freeze({ preflight: 'GUARD05_PREFLIGHT=', main: 'GUARD05_RESULT=' })

function completeState(st, spec) {
  return st?.appHandle === spec.appHandle && st.windowId === spec.windowId &&
    typeof st.snapshotId === 'string' && st.snapshotId.length > 0 && typeof st.tree === 'string' &&
    st.tree.length > 0 && st.truncated === false && st.hasUnreadableElements === false
}

export function buildPreflightProgram({ appHandle, windowId }) {
  const specJson = JSON.stringify({ appHandle, windowId })
  const codesJson = JSON.stringify(KNOWN_ERROR_CODES)
  // Keep task bindings local even in the persistent cua_run_code environment.
  const code = `
await (async () => {
const SPEC = __SPEC_JSON__;
const completeState = ${completeState.toString()};
const KNOWN_ERROR_CODES = __CODES_JSON__;
const extractErrorCode = __EXTRACT_FN__;
const out = { listed: false, stateOk: false, windowId: null, snapshotId: null, treeLength: 0, treeFingerprint: null, errorCode: null };
try {
  const lw = await tools.cua({ method: 'listWindows', params: { appHandle: SPEC.appHandle } });
  const arr = Array.isArray(lw) ? lw : (lw && Array.isArray(lw.windows) ? lw.windows : []);
  out.listed = arr.some(w => w && String(w.windowId) === SPEC.windowId);
  if (!out.listed) out.errorCode = 'TARGET_WINDOW_NOT_LISTED';
  else {
    const st = await tools.cua({ method: 'getState', params: { appHandle: SPEC.appHandle, windowId: SPEC.windowId, showDiff: false } });
    if (!completeState(st, SPEC)) out.errorCode = 'OBSERVATION_MISMATCH';
    else {
      const tree = st.tree;
      let h = 0x811c9dc5;
      for (let i = 0; i < tree.length; i++) { h ^= tree.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
      out.stateOk = true; out.windowId = String(st.windowId); out.snapshotId = st.snapshotId;
      out.treeLength = tree.length; out.treeFingerprint = h.toString(16).padStart(8, '0');
    }
  }
} catch (e) {
  out.errorCode = extractErrorCode(e && e.message ? e.message : String(e));
  if (out.errorCode === 'UNKNOWN_ERROR') out.errorCode = 'PREFLIGHT_TOOL_ERROR';
}
const line = 'GUARD05_PREFLIGHT=' + JSON.stringify(out);
if (typeof inspect === 'function') inspect(line); else console.log(line);
})();
`
  return code
    .replace('__SPEC_JSON__', () => specJson)
    .replace('__CODES_JSON__', () => codesJson)
    .replace('__EXTRACT_FN__', () => extractErrorCode.toString())
}

export function buildTwoStepProgram(spec) {
  const specJson = JSON.stringify({
    appHandle: spec.appHandle, windowId: spec.windowId, steps: spec.steps,
    waitBeforeSecond: spec.waitBeforeSecond, deadlineMs: spec.deadlineMs, busyRetry: spec.busyRetry,
  })
  const code = `
await (async () => {
const SPEC = __SPEC_JSON__;
const completeState = ${completeState.toString()};
const KNOWN_ERROR_CODES = __CODES_JSON__;
const BUSY_CODES = __BUSY_JSON__;
const extractErrorCode = __EXTRACT_FN__;
const classifyToolFailure = __CLASSIFY_FN__;
const readNodeValue = __NODE_FN__;
const BUSY = new Set(BUSY_CODES);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const taskStart = Date.now();
const obsLog = [];
let immediateNext; // Only the verified post-state, never a snapshot from before a wait or retry.
const treeOf = s => (s && typeof s.tree === 'string' ? s.tree : '');
async function freshState() {
  const st = await tools.cua({ method: 'getState', params: { appHandle: SPEC.appHandle, windowId: SPEC.windowId, showDiff: false } });
  const at = Date.now();
  const tree = treeOf(st);
  const snap = st && typeof st.snapshotId === 'string' ? st.snapshotId : null;
  if (obsLog.length < 80) obsLog.push({ treeReadAt: at, snapshotId: snap, windowId: st && st.windowId != null ? String(st.windowId) : null, treeLength: tree.length });
  if (!completeState(st, SPEC)) return { ok: false, code: 'OBSERVATION_MISMATCH', at };
  return { ok: true, tree, snapshotId: snap, at };
}
function stopAttempt(rec, a, extra) {
  rec.attempts.push(Object.assign({ attempt: a, method: rec.method, intentAt: null, dispatched: false, preDispatchRefused: true }, extra));
  rec.stoppedEarly = true; rec.stopCode = extra.stopCode || extra.errorCode || 'stopped';
  return rec;
}
async function runStep(idx) {
  const step = SPEC.steps[idx];
  const rec = { step: idx + 1, method: step.method, attempts: [], verified: false, lastVerifiedStepCandidate: false, stoppedEarly: false, skippedBeforeDispatch: false, stopCode: null };
  for (let a = 0; a <= SPEC.busyRetry.maxRetries; a++) {
    if (Date.now() - taskStart >= SPEC.deadlineMs) return stopAttempt(rec, a, { errorCode: 'TASK_DEADLINE_EXCEEDED', stage: 'deadline' });
    let fresh;
    try { fresh = immediateNext ?? await freshState(); immediateNext = undefined; }
    catch (e) { return stopAttempt(rec, a, { treeReadAt: Date.now(), errorCode: extractErrorCode(e && e.message ? e.message : String(e)), stage: 'pre-observe' }); }
    if (!fresh.ok) return stopAttempt(rec, a, { treeReadAt: fresh.at, errorCode: fresh.code, stage: 'pre-observe' });
    const preNode = readNodeValue(fresh.tree, step.params.elementId);
    if (!preNode.ok || !preNode.writable) {
      rec.staleObservationRefused = true;
      return stopAttempt(rec, a, { treeReadAt: fresh.at, errorCode: preNode.reason === 'ambiguous' ? 'TARGET_NODE_AMBIGUOUS' : 'ELEMENT_NOT_IN_FRESH_OBSERVATION', elementVerifiedInTree: false });
    }
    if (preNode.value === step.params.value)
      return stopAttempt(rec, a, { treeReadAt: fresh.at, errorCode: 'VERIFICATION_PREEXISTING', verificationIndependent: false });
    const params = Object.assign({}, step.params, { appHandle: SPEC.appHandle, windowId: SPEC.windowId });
    params.snapshotId = fresh.snapshotId;
    const intentAt = Date.now();
    let res = null, failure = null;
    try { res = await tools.cua({ method: step.method, params }); } catch (e) {
      const m = String(e && e.message ? e.message : e);
      failure = classifyToolFailure({ message: m, code: e && e.code });
      const errMsg = m.slice(0, 240);
      const disp = failure.dispatched;
      rec.attempts.push({ attempt: a, method: step.method, treeReadAt: fresh.at, intentAt, replyAt: Date.now(), dispatched: disp, errorCode: failure.code, errorDetail: failure.detail, errorMessage: errMsg, busy: failure.busy, unknownOutcome: disp !== false });
      if (disp === false && failure.busy && a < SPEC.busyRetry.maxRetries && Date.now() - taskStart < SPEC.deadlineMs) { await sleep(SPEC.busyRetry.delayMs); continue; }
      rec.stoppedEarly = true; rec.stopCode = failure.detail || failure.code; return rec;
    }
    const replyAt = Date.now();
    // 缺 dispatched 布尔或 null 一律结果未知，绝不默认已发或未发。
    const dispatched = res && typeof res.dispatched === 'boolean' ? res.dispatched : null;
    const fc = res && typeof res.foregroundChanged === 'boolean' ? res.foregroundChanged : null;
    rec.attempts.push({ attempt: a, method: step.method, treeReadAt: fresh.at, intentAt, replyAt, dispatched, foregroundChanged: fc, errorCode: null, snapshotId: fresh.snapshotId });
    if (dispatched !== true) {
      rec.stoppedEarly = true; rec.stopCode = dispatched === false ? (typeof res?.errorCode === 'string' ? res.errorCode : 'not-dispatched') : 'DISPATCHED_UNKNOWN';
      return rec;
    }
    let verified = false, verifyCode = null;
    try {
      const post = await freshState();
      const postNode = readNodeValue(post.tree, step.params.elementId);
      if (!post.ok) verifyCode = post.code;
      verified = Boolean(post.ok && postNode.ok && postNode.writable && postNode.value === step.params.value && postNode.value !== preNode.value);
      if (idx === 0 && verified && fc === false && !SPEC.waitBeforeSecond) immediateNext = post;
    } catch (e) { verifyCode = extractErrorCode(e && e.message ? e.message : String(e)); }
    rec.verified = verified;
    rec.lastVerifiedStepCandidate = verified && fc === false;
    rec.verifyErrorCode = verifyCode;
    if (!rec.lastVerifiedStepCandidate) {
      rec.stoppedEarly = true;
      rec.stopCode = fc === true ? 'foreground-changed' : (fc === null ? 'foreground-unknown' : (verifyCode || 'verification-failed'));
      return rec;
    }
    return rec;
  }
  return rec;
}
const summary = { steps: [], wait: null, stopReason: null, treeReads: obsLog };
try {
  const r1 = await runStep(0);
  summary.steps.push(r1);
  if (r1.lastVerifiedStepCandidate && !r1.stoppedEarly) {
    if (SPEC.waitBeforeSecond) {
      const w = SPEC.waitBeforeSecond; const w0 = Date.now(); const wLimit = Math.min(w0 + w.timeoutMs, taskStart + SPEC.deadlineMs);
      let polls = 0, satisfied = false, interruptedCode = null;
      while (Date.now() < wLimit && polls < 100) {
        polls++;
        try {
          const st = await freshState();
          if (!st.ok) { interruptedCode = st.code; break; }
          const n = readNodeValue(st.tree, w.elementId);
          if (n.ok && n.value.includes(w.containsValue)) { satisfied = true; break; }
        } catch (e) { interruptedCode = extractErrorCode(e && e.message ? e.message : String(e)); break; }
        const remain = wLimit - Date.now(); if (remain <= 0) break;
        await sleep(Math.min(w.intervalMs, remain));
      }
      summary.wait = { polls, satisfied, interruptedCode, elapsedMs: Date.now() - w0, timeoutMs: w.timeoutMs };
      if (!satisfied) summary.stopReason = interruptedCode || 'condition-timeout';
    }
    if (!summary.stopReason) { const r2 = await runStep(1); summary.steps.push(r2); }
    else summary.steps.push({ step: 2, method: SPEC.steps[1].method, attempts: [], verified: false, stoppedEarly: false, skippedBeforeDispatch: true });
  } else {
    summary.steps.push({ step: 2, method: SPEC.steps[1].method, attempts: [], verified: false, stoppedEarly: false, skippedBeforeDispatch: true });
    if (r1.stopCode) summary.stopReason = r1.stopCode;
  }
  const r2 = summary.steps[1];
  if (r2 && r2.attempts.length && !summary.stopReason && r2.stopCode) summary.stopReason = r2.stopCode;
} catch (fatal) { summary.stopReason = summary.stopReason || extractErrorCode(fatal && fatal.message ? fatal.message : String(fatal)); }
summary.treeReads = obsLog.slice(-80);
const line = 'GUARD05_RESULT=' + JSON.stringify(summary);
if (typeof inspect === 'function') inspect(line); else console.log(line);
})();
`
  return code
    .replace('__SPEC_JSON__', () => specJson)
    .replace('__CODES_JSON__', () => JSON.stringify(KNOWN_ERROR_CODES))
    .replace('__BUSY_JSON__', () => JSON.stringify(BUSY_CODES))
    .replace('__EXTRACT_FN__', () => extractErrorCode.toString())
    .replace('__CLASSIFY_FN__', () => classifyToolFailure.toString())
    .replace('__NODE_FN__', () => readNodeValue.toString())
}
