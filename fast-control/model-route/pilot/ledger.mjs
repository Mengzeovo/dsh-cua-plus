import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

const GENESIS_PREV_HASH = '0'.repeat(64)
const SAFE_STEP_ID_RE = /^[A-Za-z0-9._:/#-]{1,128}$/
const SAFE_CODE_RE = /^[A-Z][A-Z0-9_]{0,63}$/
const VALID_OUTCOMES = new Set(['proposal', 'refused', 'failed', 'invalid-output', 'timeout', 'cancelled', 'unknown'])
let tmpCounter = 0

export class PilotLedgerError extends Error {
  constructor(code, message = code) {
    super(message)
    this.name = 'PilotLedgerError'
    this.code = code
  }
}
const fail = (code, msg) => { throw new PilotLedgerError(code, msg) }

function sha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex')
}

function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']'
  return '{' + Object.keys(value).sort().map((k) => JSON.stringify(k) + ':' + stableStringify(value[k])).join(',') + '}'
}

function hashEvent(e) {
  return sha256(stableStringify({ seq: e.seq, atMs: e.atMs, type: e.type, prevHash: e.prevHash, data: e.data }))
}

function writeFileAtomic(filePath, text) {
  const dir = path.dirname(filePath)
  const tmp = path.join(dir, 'ledger.json.tmp-' + process.pid + '-' + (++tmpCounter))
  const fd = fs.openSync(tmp, 'wx')
  try {
    fs.writeSync(fd, text, 0, 'utf8')
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  fs.renameSync(tmp, filePath)
}

function sanitizeSettleFields(input) {
  const outcome = VALID_OUTCOMES.has(input?.outcome) ? input.outcome : 'unknown'
  const code = typeof input?.code === 'string' && SAFE_CODE_RE.test(input.code) ? input.code : 'UNKNOWN'
  const numOrNull = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : null)
  const usage = input?.usage && typeof input.usage === 'object'
    ? { inputTokens: numOrNull(input.usage.inputTokens), outputTokens: numOrNull(input.usage.outputTokens) }
    : null
  const durationMs = Number.isFinite(input?.durationMs) && input.durationMs >= 0 ? Math.round(input.durationMs) : 0
  const proposalKind = ['choose', 'stop', 'handoff'].includes(input?.proposalKind) ? input.proposalKind : null
  const proposalIndex = Number.isSafeInteger(input?.proposalIndex) && input.proposalIndex >= 0 ? input.proposalIndex : null
  return { outcome, code, maybeBilled: input?.maybeBilled !== false, usage, durationMs, proposalKind, proposalIndex }
}

function foldEvents(events) {
  const steps = new Map()
  const routeCounts = {}
  const skips = []
  let reservedCostMicro = 0
  let halted = false
  let haltCodeValue = null
  for (const ev of events) {
    if (ev.type === 'genesis') {
      for (const r of ev.data.routeKeys) routeCounts[r] = 0
      continue
    }
    if (ev.type === 'skip') {
      skips.push(Object.freeze({ ...ev.data }))
      continue
    }
    if (ev.type === 'reserve') {
      const d = ev.data
      steps.set(d.stepId, { stepId: d.stepId, routeKey: d.routeKey, attemptIndex: d.attemptIndex, state: 'reserved', worstCaseCostMicro: d.worstCaseCostMicro, reservedAtMs: ev.atMs, outcome: null, code: null, maybeBilled: null, usage: null, durationMs: null, proposalKind: null, proposalIndex: null })
      routeCounts[d.routeKey] = (routeCounts[d.routeKey] ?? 0) + 1
      reservedCostMicro += d.worstCaseCostMicro
      continue
    }
    if (ev.type === 'settle') {
      const cur = steps.get(ev.data.stepId)
      if (cur && cur.state === 'reserved') {
        steps.set(ev.data.stepId, { ...cur, ...ev.data.fields, state: 'settled' })
      }
      continue
    }
    if (ev.type === 'reconcile') {
      const cur = steps.get(ev.data.stepId)
      if (cur && cur.state === 'reserved') {
        steps.set(ev.data.stepId, { ...cur, state: 'interrupted', outcome: 'unknown', code: 'INTERRUPTED_MAYBE_BILLED', maybeBilled: true, durationMs: 0 })
      }
      continue
    }
    if (ev.type === 'halt') {
      halted = true
      haltCodeValue = ev.data.code
      continue
    }
  }
  return { steps, routeCounts, skips, reservedCostMicro, halted, haltCode: haltCodeValue }
}

export function openPilotLedger(options = {}) {
  const { ledgerDir, permitId, budgetCapMicro, routeKeys, maxPerRoute, maxTotalCalls } = options
  if (typeof ledgerDir !== 'string' || !ledgerDir || !path.isAbsolute(ledgerDir)) fail('INVALID_LEDGER_DIR', 'ledgerDir 必须是绝对路径')
  if (typeof permitId !== 'string' || !permitId || !Array.isArray(routeKeys) || routeKeys.length === 0) fail('INVALID_LEDGER_OPTIONS')
  if (!Number.isSafeInteger(budgetCapMicro) || budgetCapMicro <= 0 || !Number.isSafeInteger(maxPerRoute) || maxPerRoute <= 0 || !Number.isSafeInteger(maxTotalCalls) || maxTotalCalls <= 0) fail('INVALID_LEDGER_OPTIONS')

  fs.mkdirSync(ledgerDir, { recursive: true })
  const lst = fs.lstatSync(ledgerDir)
  if (!lst.isDirectory() || lst.isSymbolicLink()) fail('INVALID_LEDGER_DIR', 'ledgerDir 不能是符号链接或非目录')
  const lockDir = path.join(ledgerDir, '.pilot-lock')
  const lockOwnerFile = path.join(lockDir, 'owner.json')
  const token = crypto.randomBytes(16).toString('hex')
  try {
    fs.mkdirSync(lockDir)
  } catch (e) {
    if (e && e.code === 'EEXIST') fail('LEDGER_LOCKED', '账本已被其他实例占用或存在未清理锁')
    throw e
  }
  const removeOwnLock = () => {
    try {
      const raw = JSON.parse(fs.readFileSync(lockOwnerFile, 'utf8'))
      if (raw.token === token && raw.pid === process.pid) {
        fs.unlinkSync(lockOwnerFile)
        fs.rmdirSync(lockDir)
      }
    } catch { /* 锁文件已不存在或不可读时不强删 */ }
  }

  let closed = false
  try {
    const ownerFd = fs.openSync(lockOwnerFile, 'wx')
    try {
      fs.writeSync(ownerFd, JSON.stringify({ token, pid: process.pid, createdAtMs: Date.now() }), 0, 'utf8')
      fs.fsyncSync(ownerFd)
    } finally { fs.closeSync(ownerFd) }

    const file = path.join(ledgerDir, 'ledger.json')
    let events = []
    if (fs.existsSync(file)) {
      let parsed
      try { parsed = JSON.parse(fs.readFileSync(file, 'utf8')) } catch { fail('LEDGER_CORRUPT', '账本 JSON 无法解析') }
      if (!parsed || parsed.schemaVersion !== 1 || !Array.isArray(parsed.events) || parsed.events.length === 0) fail('LEDGER_CORRUPT', '账本结构无效')
      let prev = GENESIS_PREV_HASH
      for (let i = 0; i < parsed.events.length; i++) {
        const e = parsed.events[i]
        if (!e || e.seq !== i + 1 || e.prevHash !== prev || typeof e.hash !== 'string' || hashEvent(e) !== e.hash) fail('LEDGER_CORRUPT', '账本哈希链断裂')
        prev = e.hash
      }
      if (parsed.lastHash !== prev) fail('LEDGER_CORRUPT', '账本尾哈希不符')
      if (parsed.events[0].type !== 'genesis' || parsed.events[0].data.permitId !== permitId) fail('LEDGER_PERMIT_MISMATCH', '账本许可 ID 不匹配')
      const g = parsed.events[0].data
      if (g.budgetCapMicro < budgetCapMicro) fail('LEDGER_BUDGET_CAP_INCREASE', '不得通过重开提高已存预算上限')
      if (g.maxPerRoute !== maxPerRoute || g.maxTotalCalls !== maxTotalCalls || stableStringify(g.routeKeys) !== stableStringify(routeKeys)) fail('LEDGER_CONFIG_MISMATCH', '账本固定配额配置不一致')
      events = parsed.events.map((e) => structuredClone(e))
    } else {
      const genesis = { seq: 1, atMs: Date.now(), type: 'genesis', prevHash: GENESIS_PREV_HASH, data: { permitId, budgetCapMicro, routeKeys: [...routeKeys], maxPerRoute, maxTotalCalls } }
      genesis.hash = hashEvent(genesis)
      events = [genesis]
    }

    const effectiveBudgetCap = budgetCapMicro
    const persist = () => {
      const last = events[events.length - 1]
      writeFileAtomic(file, JSON.stringify({ schemaVersion: 1, lastHash: last.hash, events }, null, 2) + '\n')
    }
    const appendEvent = (type, data, atMs = Date.now()) => {
      const last = events[events.length - 1]
      const e = { seq: last.seq + 1, atMs: Number.isFinite(atMs) ? atMs : Date.now(), type, prevHash: last.hash, data }
      e.hash = hashEvent(e)
      events.push(e)
      persist()
    }

    persist()
    // 崩溃恢复对账：上次进程退出时仍处于 reserved 的步骤一律视为中断且可能已计费，永不重发。
    let view = foldEvents(events)
    const orphans = [...view.steps.values()].filter((s) => s.state === 'reserved')
    if (orphans.length > 0) {
      for (const o of orphans) {
        const last = events[events.length - 1]
        const e = { seq: last.seq + 1, atMs: Date.now(), type: 'reconcile', prevHash: last.hash, data: { stepId: o.stepId } }
        e.hash = hashEvent(e)
        events.push(e)
      }
      persist()
      view = foldEvents(events)
    }

    const assertOpenAndLocked = () => {
      if (closed) fail('LEDGER_CLOSED', '账本已关闭')
      let owner = null
      try { owner = JSON.parse(fs.readFileSync(lockOwnerFile, 'utf8')) } catch { fail('LEDGER_LOCK_LOST', '账本锁文件缺失') }
      if (owner.token !== token || owner.pid !== process.pid) fail('LEDGER_LOCK_LOST', '账本锁所有权已丢失')
    }

    return {
      permitId: events[0].data.permitId,
      budgetCapMicro: effectiveBudgetCap,
      routeCounts: () => ({ ...view.routeCounts }),
      totalAdmitted: () => Object.values(view.routeCounts).reduce((a, b) => a + b, 0),
      reservedCostMicro: () => view.reservedCostMicro,
      hasStep: (stepId) => view.steps.has(stepId),
      getStep: (stepId) => { const s = view.steps.get(stepId); return s ? { ...s } : undefined },
      steps: () => [...view.steps.values()].map((s) => ({ ...s })),
      skips: () => view.skips.map((s) => ({ ...s })),
      isHalted: () => view.halted,
      haltCode: () => view.haltCode,
      recordSkip({ stepId, routeKey, code, atMs }) {
        assertOpenAndLocked()
        const safeCode = typeof code === 'string' && SAFE_CODE_RE.test(code) ? code : 'UNKNOWN'
        appendEvent('skip', { stepId: typeof stepId === 'string' ? stepId.slice(0, 128) : '', routeKey, code: safeCode }, atMs)
        view = foldEvents(events)
      },
      reserveStep({ stepId, routeKey, worstCaseCostMicro, attemptIndex, atMs } = {}) {
        assertOpenAndLocked()
        if (view.halted) fail('LEDGER_HALTED', '账本已因安全事件熔断')
        if (typeof stepId !== 'string' || !SAFE_STEP_ID_RE.test(stepId)) fail('INVALID_STEP_ID')
        if (!routeKeys.includes(routeKey)) fail('ROUTE_NOT_IN_PLAN')
        if (!Number.isSafeInteger(worstCaseCostMicro) || worstCaseCostMicro < 0) fail('INVALID_COST')
        if (view.steps.has(stepId)) fail('REPLAY_REJECTED', '步骤已预留或执行过，禁止重放')
        if ((view.routeCounts[routeKey] ?? 0) >= maxPerRoute) fail('ROUTE_CALL_CAP', '该路线次数已达上限')
        if (Object.values(view.routeCounts).reduce((a, b) => a + b, 0) >= maxTotalCalls) fail('TOTAL_CALL_CAP', '总次数已达上限')
        if (view.reservedCostMicro + worstCaseCostMicro > effectiveBudgetCap) fail('BUDGET_CAP_EXCEEDED', '预留后最坏费用超过预算上限')
        appendEvent('reserve', { stepId, routeKey, worstCaseCostMicro, attemptIndex: Number.isSafeInteger(attemptIndex) ? attemptIndex : 0 }, atMs)
        view = foldEvents(events)
        return view.steps.get(stepId)
      },
      settleStep({ stepId, atMs, ...fields } = {}) {
        assertOpenAndLocked()
        const cur = view.steps.get(stepId)
        if (!cur || cur.state !== 'reserved') fail('STEP_NOT_RESERVED', '步骤未处于在途预留状态')
        appendEvent('settle', { stepId, fields: sanitizeSettleFields(fields) }, atMs)
        view = foldEvents(events)
        return view.steps.get(stepId)
      },
      halt(code, atMs) {
        assertOpenAndLocked()
        if (view.halted) return
        appendEvent('halt', { code: typeof code === 'string' && SAFE_CODE_RE.test(code) ? code : 'PILOT_HALTED' }, atMs)
        view = foldEvents(events)
      },
      close() {
        if (closed) return
        closed = true
        removeOwnLock()
      },
    }
  } catch (e) {
    closed = true
    removeOwnLock()
    throw e
  }
}
