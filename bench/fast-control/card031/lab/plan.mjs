import assert from 'node:assert/strict'
import { win32 } from 'node:path'
import { checkDoctor } from '../../../rc4/host/guard.mjs'

export const OUTER_SIGNAL_MS = 45000
export const BUSINESS_TIMEOUT_MS = 6000
export const MAX_OBSERVATIONS = 80
export const RC4_VERSION = '0.3.0-rc.4'
export const RC4_ASAR_SHA256 = '715c9f5238f0a22f374506f3c529efb6f5085119703e8a7acc47e1982f58f80e'
export const DEFAULT_HOST_ENTRY = 'bench/fast-control/card031/host/entry.mjs'
export const TASK_ORDER = Object.freeze([
  Object.freeze({ scenario: 'clear', side: 'S' }),
  Object.freeze({ scenario: 'clear', side: 'P' }),
  Object.freeze({ scenario: 'delayed', side: 'P' }),
  Object.freeze({ scenario: 'delayed', side: 'S' }),
])

const HEX64 = /^[0-9a-f]{64}$/

export function validateBatchId(batchId) {
  assert.equal(typeof batchId, 'string', 'batchId must be string')
  assert.match(batchId, /^[A-Za-z0-9][A-Za-z0-9-]{1,31}$/, 'batchId must be 2-32 safe chars')
  return batchId
}

export function assertHostEntryRel(rel = DEFAULT_HOST_ENTRY) {
  assert.equal(typeof rel, 'string')
  assert.ok(!win32.isAbsolute(rel) && !rel.includes('..') && rel.endsWith('.mjs') && !/^[a-zA-Z]:/.test(rel), 'hostEntryRel must be safe relative .mjs')
  return rel
}

export function assertCommonFiles(files) {
  assert.ok(files && typeof files === 'object')
  for (const k of ['archive', 'target', 'electronExe', 'asar']) assert.match(files[k] ?? '', HEX64, 'missing sha for ' + k)
  assert.equal(files.asar, RC4_ASAR_SHA256, 'app.asar must be pinned 0.3.0-rc.4 hash')
  return files
}

export function createTaskPlan({ batchId, revision, guestBaseDir, hostEntryRel = DEFAULT_HOST_ENTRY }) {
  validateBatchId(batchId)
  assert.match(revision, /^[0-9a-f]{40}$/, 'revision must be 40-hex commit')
  assert.ok(typeof guestBaseDir === 'string' && win32.isAbsolute(guestBaseDir), 'guestBaseDir must be absolute win32 path')
  const base = win32.normalize(guestBaseDir)
  assertHostEntryRel(hostEntryRel)
  const seenIds = new Set(), seenRoots = new Set()
  return TASK_ORDER.map(({ scenario, side }, index) => {
    const taskId = 'c031-' + batchId + '-' + (index + 1)
    const root = win32.join(base, 'card031-' + taskId)
    assert.ok(!seenIds.has(taskId) && !seenRoots.has(root))
    seenIds.add(taskId); seenRoots.add(root)
    return Object.freeze({ index, taskId, scenario, side, batchId, revision, root,
      home: win32.join(root, 'home'), hostEntryRel, signalTimeoutMs: OUTER_SIGNAL_MS })
  })
}

export function assertPinsForTask(task, pins) {
  assert.ok(pins && typeof pins === 'object')
  assert.equal(pins.root, task.root, 'pins.root mismatch')
  assert.equal(pins.side, task.side, 'pins.side mismatch')
  assert.equal(pins.revision, task.revision, 'pins.revision mismatch')
  assert.equal(pins.batchId, task.batchId, 'pins.batchId mismatch')
  const f = assertCommonFiles(pins.files)
  for (const k of ['exe', 'js', 'protocol']) assert.match(f[k] ?? '', HEX64, 'missing sha for ' + k)
  if (task.side === 'P') assert.match(f.patch ?? '', HEX64, 'P patch sha required')
  else assert.equal(f.patch, null, 'S patch must be null')
  return pins
}

export function buildTaskConfig(task, { pins, doctor, resultPath, launchPath, readyPath, hostEntryRel } = {}) {
  checkDoctor(doctor)
  assertPinsForTask(task, pins)
  assert.equal(task.signalTimeoutMs, OUTER_SIGNAL_MS)
  const entryRel = assertHostEntryRel(hostEntryRel ?? task.hostEntryRel ?? DEFAULT_HOST_ENTRY)
  const config = {
    taskId: task.taskId, side: task.side, scenario: task.scenario, root: task.root,
    pins, doctor,
    resultPath: resultPath ?? win32.join(task.root, 'host-result.json'),
    launchPath: launchPath ?? win32.join(task.root, 'host-launch.json'),
    readyPath: readyPath ?? win32.join(task.root, 'host-ready.json'),
    signalTimeoutMs: OUTER_SIGNAL_MS, hostEntryRel: entryRel,
  }
  assert.equal('launch' in config, false)
  return config
}
