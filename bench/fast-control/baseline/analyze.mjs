// 离线单轮原始证据复算（与 CLI、self-check 共用，避免循环依赖；永不读取 analysis.json）。
import { readFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { taskBindingHash } from './tasks.mjs'
import { verifyProtocol } from './protocol.mjs'
import { assessEvidence } from './judge.mjs'
import { extractTiming } from './extract.mjs'

const readJson = p => JSON.parse(readFileSync(p, 'utf8'))

function findSessionLog(runDir) {
  for (const name of ['session.v4.jsonl.zstd', 'session.v4.jsonl', 'session.jsonl', 'session.json']) {
    const p = join(runDir, name)
    if (existsSync(p)) return readFileSync(p)
  }
  return null
}

function findHeadlessJson(runDir) {
  for (const name of ['host.jsonl', 'headless.jsonl']) {
    const p = join(runDir, name)
    if (existsSync(p)) return readFileSync(p, 'utf8')
  }
  return null
}

/**
 * 离线分析一个 run 目录：只读目录内的原始 card/receipt/identity/会话日志/host.jsonl。
 * 永不读取已有 analysis.json；每次重新计算独立判读、证据门禁与计时。
 */
export function analyzeRunDirectory(runDir, { protocol } = {}) {
  assert.ok(protocol, 'analyzeRunDirectory 需要已封存 protocol')
  verifyProtocol(protocol)
  const card = readJson(join(runDir, 'card.json'))
  const receipt = readJson(join(runDir, 'receipt.json'))
  const identity = readJson(join(runDir, 'identity.json'))
  const sessionLog = findSessionLog(runDir)
  const headlessJson = findHeadlessJson(runDir)
  if (sessionLog === null && headlessJson === null) throw new Error('runDir 缺少本轮会话日志与 host.jsonl: ' + runDir)

  const dedicatedRequests = Number.isSafeInteger(receipt.telemetry?.dedicatedRequests) && receipt.telemetry.dedicatedRequests >= 0
    ? receipt.telemetry.dedicatedRequests : undefined
  const timing = extractTiming(
    sessionLog !== null
      ? { sessionLog, ...(headlessJson !== null ? { headlessJson } : {}), roundStartedAtMs: receipt.roundStartedAtMs, roundEndedAtMs: receipt.roundEndedAtMs, timedOut: receipt.stoppedBy === 'timeout', ...(dedicatedRequests !== undefined ? { dedicatedRequests } : {}) }
      : { headlessJson, roundStartedAtMs: receipt.roundStartedAtMs, roundEndedAtMs: receipt.roundEndedAtMs },
  )
  const assessment = assessEvidence({
    card, receipt, identity, protocol, timing,
    sessionEvidence: { present: sessionLog !== null },
  })
  const run = {
    scenario: card.kind,
    side: identity.side ?? null,
    round: receipt.round ?? null,
    slot: receipt.slot ?? null,
    pairKey: receipt.pairKey ?? null,
    positionInPair: receipt.positionInPair ?? null,
    roundToken: card.roundToken ?? null,
    taskBindingSha256: taskBindingHash(card),
    runDir: resolve(runDir),
    plusCommit: identity.plusCommit ?? null,
    provenance: assessment.provenance,
    protocolSha256: typeof receipt.protocolSha256 === 'string' ? receipt.protocolSha256 : null,
    evidenceComplete: assessment.evidenceComplete,
    usableAsMeasuredBaseline: assessment.usableAsMeasuredBaseline,
    taskSuccess: assessment.taskSuccess,
    resultPass: assessment.result.pass,
    timedOut: assessment.timedOut,
    stoppedBy: assessment.stoppedBy,
    validity: assessment.validity,
    endToEndMs: timing.endToEndMs,
    completeInstructionMsList: timing.steps.map(s => s.completeInstructionMs).filter(Number.isFinite),
    knownModelMsList: timing.steps.map(s => s.knownModelMs).filter(Number.isFinite),
    mainAuxRequests: timing.models.mainAuxRequests ?? null,
    dedicatedRequests: timing.models.dedicated ?? null,
    totalRequests: timing.models.totalRequests ?? null,
    totalRequestsComplete: timing.models.totalRequestsComplete === true,
  }
  return { schemaVersion: 1, cardKind: card.kind, card, assessment, timing, run }
}

