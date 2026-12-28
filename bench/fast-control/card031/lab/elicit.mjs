import assert from 'node:assert/strict'

// Exact Desktop Windows consent prompt templates (same two message variants as bench/rc4/host/scenarios.mjs).
export const CARD_APP_DISPLAY_NAME = 'Card031'
const QUESTION = 'Allow computer use to launch if needed, read, capture, and control ' + CARD_APP_DISPLAY_NAME + '?'
const MESSAGES = new Set([
  QUESTION + '\n\nOnce allowed, the agent can view and operate this app for this session.',
  QUESTION + '\n\nOnce allowed, the agent can view and operate this app. You can manage app permissions anytime in plugin settings.',
])
const PARAM_KEYS = new Set(['mode', 'message', 'requestedSchema'])

// Strict single-use session-consent matcher for one independently launched Card031 instance.
// Never matches regex over JSON; never accepts Always allow / system input / replay.
export function createCardElicitMatcher({ launch, cardExe, taskId, sid, preLaunchFixtures = [], liveSample, clock = () => performance.now() }) {
  assert.ok(launch && Number.isSafeInteger(launch.pid) && launch.pid > 0)
  assert.match(String(launch.start), /^[1-9][0-9]*$/)
  assert.match(String(launch.windowId), /^[1-9][0-9]{0,19}$/)
  assert.equal(typeof cardExe, 'string')
  assert.equal(launch.taskId, taskId, 'launch taskId mismatch')
  const audit = []
  let used = false
  async function decide(params, liveOverride) {
    let allowed = false, reason = 'UNKNOWN', choice = null
    try {
      if (used) { reason = 'REPLAY' } else {
        used = true
        if (!params || typeof params !== 'object' || Array.isArray(params)) { reason = 'BAD_PARAMS' }
        else if (Object.keys(params).some(k => !PARAM_KEYS.has(k))) { reason = 'EXTRA_PARAM_KEY' }
        else if (params.mode !== 'form' || typeof params.message !== 'string' || !MESSAGES.has(params.message)) { reason = 'MESSAGE_MISMATCH' }
        else {
          const s = params.requestedSchema
          if (!s || s.type !== 'object' || !s.properties || typeof s.properties !== 'object') reason = 'BAD_SCHEMA'
          else if (JSON.stringify(Object.keys(s.properties)) !== JSON.stringify(['decision'])) reason = 'BAD_PROPERTY_KEYS'
          else if (JSON.stringify(s.required) !== JSON.stringify(['decision'])) reason = 'BAD_REQUIRED'
          else {
            const p = s.properties.decision
            const labels = p && p.type === 'string' ? p.enum : null
            const two = ['Allow for this session', 'Deny'], four = [...two, 'Always allow', 'Always deny']
            if (!Array.isArray(labels) || (JSON.stringify(labels) !== JSON.stringify(two) && JSON.stringify(labels) !== JSON.stringify(four))) reason = 'BAD_ENUM'
            else if (liveOverride) { reason = liveOverride }
            else {
              const live = typeof liveSample === 'function' ? (await liveSample()) : null
              if (!Array.isArray(preLaunchFixtures) || preLaunchFixtures.length !== 0) reason = 'PRELAUNCH_FIXTURE_PRESENT'
              else if (!Array.isArray(live) || live.length !== 1) reason = 'LIVE_FIXTURE_COUNT'
              else {
                const f = live[0]
                const ok = f && f.pid === launch.pid && f.path === cardExe && String(f.start) === String(launch.start)
                  && (sid === undefined || f.sessionId === sid) && (f.title === undefined || f.title === 'Card031-' + taskId)
                reason = ok ? 'OK' : 'LIVE_IDENTITY_MISMATCH'
              }
            }
          }
        }
      }
    } catch { reason = 'EXCEPTION' }
    if (reason === 'OK') {
      choice = 'Allow for this session'
      allowed = true
    }
    const record = { at: clock(), allowed, reason, choice }
    audit.push(record)
    return { result: allowed ? { action: 'accept', content: { decision: choice } } : { action: 'decline' }, record }
  }
  return {
    audit,
    get used() { return used },
    async answer(params) { const r = await decide(params); return r.result },
  }
}
