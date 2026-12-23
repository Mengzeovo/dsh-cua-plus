import assert from 'node:assert/strict'
import { test } from 'node:test'
import { writeFileSync, rmSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { replayGuest } from './replay.mjs'

function sampleGuest() {
  const traces = [
    { id: 'r1', scenario: 'T1', variant: 'unattended', mode: 'unattended', topologyKind: 'cross-app-native', provenance: { kind: 'real-run', simulatedUserInput: false }, clock: { domain: 'driver-epoch-ms', aligned: true }, outcome: { status: 'completed', stopReason: null, stopReasonObserved: true, reportedAsTakeover: false, completedSteps: ['step1'], expectedSteps: ['step1'] }, provenanceKind: 'real-run', evidenceClass: '实机/真实运行证据（unattended）', sampleValid: true, runWindow: { startAt: 1000, endAt: 2000 }, actions: [{ id: 'step1', method: 'setValue', windowId: '202', hwnd: 202, treeReadAt: 1090, intentAt: 1100, dispatchAt: 1110, result: { dispatched: true, foregroundChanged: false } }], receipts: [], foreground: { startHwnd: 201, trajectory: [] }, windows: { A: { role: 'A', hwnd: 101, windowId: '101' }, B: { role: 'B', hwnd: 202, windowId: '202' } }, interventions: [] },
  ]
  return { ok: true, minSamples: 1, traces, summary: null, evaluations: null }
}

test('replayGuest 对真实轮次 trace 重算并核对已保存 summary；一致返回 ok=true，篡改分类则不一致', async () => {
  const { assembleReport } = await import('./guest-helpers.mjs')
  const { evaluateRound } = await import('./judge.mjs')
  const g = sampleGuest()
  const ev = [evaluateRound(g.traces[0])]
  g.evaluations = ev.map(v => ({ id: v.id, scenario: v.scenario, variant: v.variant, mode: v.mode, verdict: v.verdict }))
  g.summary = assembleReport({ executed: ev, notCovered: [], minSamples: 1 })
  const good = replayGuest(g)
  assert.equal(good.ok, true, JSON.stringify(good.mismatches))
  assert.equal(good.recomputedGroups.length, 1)
  const bad = structuredClone(g)
  bad.summary.groups[0].summary.classification = 'stable_repro'
  const badOut = replayGuest(bad)
  assert.equal(badOut.ok, false)
  assert.ok(badOut.mismatches.length > 0)
  assert.equal(replayGuest({ ok: true }).ok, false)
})

test('replay.mjs CLI 接受 guest.json 或目录：一致退出 0 且不写文件，不一致退出非零', async () => {
  const tmp = mkdtempSync(join(import.meta.dirname, '.tmp-replay-'))
  try {
    const { assembleReport } = await import('./guest-helpers.mjs')
    const { evaluateRound } = await import('./judge.mjs')
    const g = sampleGuest()
    const ev = [evaluateRound(g.traces[0])]
    g.summary = assembleReport({ executed: ev, notCovered: [], minSamples: 1 })
    const p = join(tmp, 'guest.json')
    writeFileSync(p, JSON.stringify(g))
    const cli = join(import.meta.dirname, 'replay.mjs')
    const ok1 = spawnSync(process.execPath, [cli, p], { encoding: 'utf8' })
    assert.equal(ok1.status, 0, ok1.stderr)
    const ok2 = spawnSync(process.execPath, [cli, tmp], { encoding: 'utf8' })
    assert.equal(ok2.status, 0, ok2.stderr)
    assert.ok(!ok2.stdout.includes('guest.json" 已写入'))
    assert.equal(g.summary.groups[0].summary.classification, 'not_reproduced')
  g.summary.groups[0].summary.classification = 'stable_repro'
    writeFileSync(p, JSON.stringify(g))
    const bad = spawnSync(process.execPath, [cli, p], { encoding: 'utf8' })
    assert.notEqual(bad.status, 0)
  } finally { rmSync(tmp, { recursive: true, force: true }) }
})
