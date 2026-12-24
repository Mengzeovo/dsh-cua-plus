// Exercise the real guest scene with streams in memory and no WinForms, VM or DSH process.
import assert from 'node:assert/strict'
import cp from 'node:child_process'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { basename, resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { scenario } from '../../rc4/host/scenarios.mjs'
import { guard05Sample } from './test-support/guard05-sample.mjs'
import { guard05Command } from './guard05-contract.mjs'
import { runGuard05 } from './guard05-scene.mjs'

for (const outcome of ['success', 'denied', 'lost', 'stopped', 'foreground', 'late', 'not-ready', 'unknown', 'lost-A', 'wrong-pid', 'B-open']) {
  test('guard05 guest: ' + outcome + ' closes started streams and never falls back', async t => {
    const id = 'rc4-00000000-0001', feature = 'v030-guard05'
    const scratch = resolve(import.meta.dirname, '../../..'), backendRevision = scenario(feature).backendRevision
    const receipt = { id, feature, archive: 'b'.repeat(64), scratch, build: { backendRevision }, provider: { host: { pid: 778 } } }
    const sample = guard05Sample({ id, archive: receipt.archive, backendRevision, now: Date.now() })
    const files = new Map(), out = {}, closed = [], calls = [], tracked = []
    const programs = [], started = []
    const foreign = { foregroundHwnd: 65796, foregroundPid: 303, foregroundProcess: 'other' }
    const a = sample.streams.A
    if (outcome === 'not-ready') {
      const pulses = Array.from({ length: 26 }, (_, i) => ({ ...a[1], ...foreign, seq: i + 2,
        tick: 110 + i * 200, wall: a[1].wall - 5000 + i * 200 }))
      a.splice(0, a.length, { ...a[0], ...foreign, wall: a[0].wall - 5010 }, ...pulses)
      a[0].startup = { beforeCreateHwnd: 65796, beforeCreatePid: 303, showCommand: 10, visibleStyle: true,
        minimized: false, threadActiveHwnd: 9001, threadFocusHwnd: 9100, shellDesktop: true }
    }
    if (outcome === 'unknown') a[0].foregroundPid = 0
    if (outcome === 'wrong-pid') a[0].pid++
    if (outcome === 'lost-A') Object.assign(a[1], foreign)
    if (outcome === 'B-open') Object.assign(sample.streams.B[0], foreign)
    if (outcome === 'late') {
      a.unshift({ ...a[0], ...foreign, tick: 50 }, { ...a[1], ...foreign, tick: 65 })
      Object.assign(a[2], { field: 'foreground', via: 'Foreground', fromHwnd: 65796, toHwnd: 9001 })
      a.forEach((e, i) => { e.seq = i + 1 })
      sample.request.baseline = { firstSeq: 3, stableSeq: 6, tick: 530 }
    }
    t.mock.method(fs, 'mkdirSync', () => {})
    t.mock.method(fs, 'writeFileSync', (path, body, opts) => {
      assert.ok(opts.flag === 'wx' && !files.has(basename(path)))
      files.set(basename(path), body)
    })
    t.mock.method(fs, 'appendFileSync', (path, body) => files.set(basename(path), files.get(basename(path)) + body))
    t.mock.method(fs, 'readFileSync', path => files.get(basename(path)))
    t.mock.method(fs, 'existsSync', path => files.has(basename(path)))
    t.mock.method(cp, 'spawnSync', (_, args) => { assert.ok(args.includes('/define:GUARD05_FIXTURE')); return { status: 0 } })
    t.mock.method(cp, 'spawn', (_, [name, title], options) => {
      assert.deepEqual(options, { stdio: ['ignore', 'pipe', 'pipe'] }, 'direct spawn; do not change activation or shell options')
      const role = name.toUpperCase(), w = sample.request.windows[role]
      assert.equal(title, w.title)
      const stdout = new PassThrough()
      out[role] = e => stdout.write(JSON.stringify(e) + '\n')
      started.push(role)
      if (role === 'B') assert.ok(files.get('guard05-A.jsonl').includes('"tick":530'), 'B started before stable A')
      queueMicrotask(() => {
        if (role === 'B') return sample.streams.B.slice(0, 2).forEach(out.B)
        if (outcome !== 'late') return a.forEach(out.A)
        a.slice(0, 2).forEach(out.A)
        setTimeout(() => a.slice(2).forEach(out.A), 100)
      })
      return { pid: w.pid, stdout, stderr: new PassThrough(), exitCode: null, kill() { closed.push(role); this.exitCode = 0; stdout.end() } }
    })
    t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports() })
    syncBuiltinESMExports()
    const command = guard05Command(id)
    const cua = { elicitations: [{ result: outcome === 'denied' ? { action: 'decline' } : { action: 'accept', content: { decision: 'Allow for this session' } } }],
      async run(code, label) {
        programs.push(label)
        assert.doesNotMatch(code, /\.(?:invoke|click|setValue|activate|typeText)\(/)
        if (label.startsWith('Select')) return { text: JSON.stringify({ ...sample.request.windows[label.at(-1)], isOnScreen: true }) }
        if (label.startsWith('Retain')) return { text: '' }
        if (label.startsWith('Observe')) {
          if (outcome === 'foreground') out.A({ ...a.at(-1), seq: 5, foregroundHwnd: 9002, foregroundPid: 202 })
          return { text: JSON.stringify(sample[label.split(' ')[2]][label.split(' ')[1]]) }
        }
        if (label.startsWith('Screenshot')) return { content: [{ type: 'image', mimeType: 'image/png', data: 'image' }] }
        calls.push(label)
        assert.deepEqual({ code, description: label }, command)
        const request = JSON.parse(files.get('guard05-request.json'))
        assert.deepEqual(request.windows, sample.request.windows)
        assert.deepEqual(request.baseline, sample.request.baseline)
        assert.ok(files.get('guard05-A.jsonl').includes('Sample') && files.get('guard05-B.jsonl').includes('Sample'))
        if (outcome === 'lost') return { text: 'observation only' }
        out.B(sample.streams.B[2])
        if (outcome === 'stopped') sample.result.report.outcome = 'yielded'
        else out.B(sample.streams.B[3])
        files.set('guard05-result.json', JSON.stringify(sample.result))
        if (outcome === 'stopped') throw new Error('guard stopped')
        return { text: 'observed' }
      },
    }
    const run = () => runGuard05({ cua, receipt, id, trackFixtures: list => tracked.push(list), recheck: async pid => assert.ok([101, 202].includes(pid)) })
    if (['not-ready', 'unknown', 'lost-A', 'wrong-pid'].includes(outcome)) {
      await assert.rejects(run, /A foreground not ready/)
      assert.equal(receipt.guard05.setup.status, 'not-ready')
      assert.deepEqual(receipt.guard05.launcher, { pid: process.pid, parentPid: process.ppid })
      if (outcome === 'not-ready') {
        assert.deepEqual(receipt.guard05.streams.A[0].startup, a[0].startup)
        assert.deepEqual(JSON.parse(files.get('guard05-A.jsonl').split('\n')[0]).startup, a[0].startup)
      }
      assert.deepEqual(receipt.guard05.streams.A.map(e => e.foregroundHwnd), a.map(e => e.foregroundHwnd))
      assert.deepEqual(started, ['A'])
      assert.deepEqual(closed, ['A'])
      assert.deepEqual(programs, [])
      assert.ok(receipt.guard05.closed && !files.has('guard05-request.json'))
      return
    }
    if (['success', 'late'].includes(outcome)) {
      await run()
      assert.deepEqual(receipt.guard05.setup, { status: 'ready', baseline: sample.request.baseline })
      assert.equal(receipt.guard05.streams.A.length, a.length)
      assert.ok(receipt.pngA && receipt.pngB && receipt.guard05.after.B)
    } else await assert.rejects(run)
    if (outcome === 'B-open') assert.deepEqual(programs, [])
    if (outcome === 'stopped') assert.equal(receipt.guard05.result.report.outcome, 'yielded')
    assert.equal(calls.length, ['denied', 'foreground', 'B-open'].includes(outcome) ? 0 : 1)
    assert.deepEqual(closed, ['B', 'A'])
    assert.deepEqual(tracked.map(list => list.length), [2, 0])
  })
}
