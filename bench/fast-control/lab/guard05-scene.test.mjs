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
import { runFocus } from './focus-scene.mjs'
import { shellSample, buttonSample, focusSample, preparedSample } from './test-support/focus-sample.mjs'

const cases = {
  guard05: ['success', 'denied', 'lost', 'stopped', 'foreground', 'late', 'not-ready', 'unknown', 'lost-A', 'wrong-pid', 'B-open'],
  focus: ['success', 'denied', 'lost', 'foreground', 'unknown', 'B-open', 'activated', 'unknown-ack', 'bad-read', 'button-focus', 'lost-click', 'read-focus', 'wrong-id', 'early', 'no-pulse'],
  prepared: ['success', 'prepared-double', 'prepared-wrong', 'prepared-lose', 'prepared-busy'],
  button: ['success', 'denied', 'bad-read', 'same-process', 'unsent', 'changed-pointer', 'timeout'],
  shell: ['success', 'denied', 'same-process', 'unsent', 'timeout', 'not-ready', 'B-open'],
}
for (const [variant, outcomes] of Object.entries(cases)) for (const outcome of outcomes) {
  test(variant + ' guest: ' + outcome + ' closes started streams and never falls back', async t => {
    const shell = variant === 'shell', button = shell || variant === 'button'
    const prepared = variant === 'button' || variant === 'prepared', focus = variant !== 'guard05'
    const kind = focus ? 'focus' : 'guard05'
    const id = 'rc4-00000000-0001', feature = shell ? 'v030-button-shell' : button ? 'v030-button-prepared'
      : prepared ? 'v030-focus-prepared' : focus ? 'v030-focus-xproc' : 'v030-guard05'
    const scratch = resolve(import.meta.dirname, '../../..'), backendRevision = scenario(feature).backendRevision
    const receipt = { id, feature, archive: 'b'.repeat(64), scratch, build: { backendRevision }, provider: { host: { pid: 778 }, server: { pid: outcome === 'same-process' ? 202 : 777 } } }
    const makeSample = shell ? shellSample : button ? buttonSample : prepared ? preparedSample : focus ? focusSample : guard05Sample
    const sample = makeSample({ id, archive: receipt.archive, backendRevision, now: Date.now() })
    if (focus) sample.streams.A.length = sample.request.baseline.stableSeq // only the baseline is available on launch
    const files = new Map(), out = {}, closed = [], calls = [], tracked = []
    const programs = [], started = []
    const foreign = { foregroundHwnd: 65796, foregroundPid: 303, foregroundProcess: 'other' }
    const a = sample.streams.A
    if (outcome === 'prepared-double') a.push({ ...a[2], seq: a.length + 1, tick: 3450, wall: Date.now() })
    if (outcome === 'prepared-wrong') a[2].hwnd++
    if (outcome === 'prepared-lose') Object.assign(a.at(-1), foreign)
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
    t.mock.method(cp, 'spawnSync', (_, args) => {
      assert.ok(args.includes('/define:GUARD05_FIXTURE'))
      assert.equal(args.includes('/define:FOCUS_FIXTURE'), focus)
      assert.equal(args.includes('/define:PREPARED_A'), prepared)
      assert.equal(args.includes('/define:BUTTON_MESSAGE_FIXTURE'), button)
      assert.equal(args.includes('/define:SHELL_WITNESS'), shell)
      return { status: 0 }
    })
    t.mock.method(cp, 'spawn', (_, [name, title], options) => {
      assert.deepEqual(options, { stdio: ['ignore', 'pipe', 'pipe'] }, 'direct spawn; do not change activation or shell options')
      const role = name.toUpperCase(), w = sample.request.windows[role]
      assert.equal(title, w.title)
      const stdout = new PassThrough()
      out[role] = e => stdout.write(JSON.stringify(e) + '\n')
      started.push(role)
      if (role === 'B') {
        assert.ok(files.get(kind + '-A.jsonl').includes('"tick":' + sample.request.baseline.tick), 'B started before stable A')
        if (prepared || shell) assert.deepEqual(tracked.map(list => list.length), [1])
      }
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
        if (focus && label.startsWith('Resolve B ')) {
          assert.ok(code.includes('await W.getAccessibilityTree()') && code.includes('findControl(fresh,'))
          assert.doesNotMatch(code, /W[.](?:setValue|invoke|click|activate)[(]/)
          if (outcome === 'read-focus' && !calls.length) out.A({ ...a.at(-1), seq: 5, via: 'Deactivated' })
          return { text: JSON.stringify(outcome === 'wrong-id' ? '42/9199' : '42/910' + (calls.length + 1)) }
        }
        if (focus && label.startsWith('Focus B ')) {
          assert.doesNotMatch(code, /[.](?:activate|click|pressKey|typeText|show|paste)[(]/)
          const i = calls.length
          assert.equal(label, i === 0 ? 'Focus B setValue' : 'Focus B invoke')
          assert.ok(i < 2 && !code.includes('getAccessibilityTree') && code.includes(`const el = "42/910${i + 1}"`))
          assert.deepEqual(code.match(/W[.](?:setValue|invoke)[(]/g), [i ? 'W.invoke(' : 'W.setValue('])
          calls.push(label)
          if (!i && outcome === 'activated') out.B({ ...sample.streams.B[2], field: 'activation', via: 'Activated' })
          else if (!i && outcome !== 'lost') out.B({ ...sample.streams.B[2], wall: outcome === 'early' ? 1 : Date.now() })
          else if (i && outcome !== 'lost-click') {
            const e = { ...sample.streams.B[4], wall: Date.now() }
            if (button) e.buttonTrace = { ...e.buttonTrace, enteredAt: e.wall, sent: outcome !== 'unsent' }
            out.B(e)
            if (outcome === 'timeout') throw new Error('indeterminate after send')
            if (button) {
              const b = sample.streams.B[5].buttonTrace
              b.enteredAt = e.wall
              if (outcome === 'changed-pointer') b.pointerSame = false
            }
          }
          const wall = Date.now() + 20
          const pulse = { ...a.at(-1), seq: a.length + 1 + i, tick: a.at(-1).tick + 220 + i * 400, wall }
          if (outcome !== 'no-pulse') out.A(pulse)
          out.B({ ...sample.streams.B[i ? 5 : 3], wall })
          if (button && i) for (let n = 1; n <= 7; n++) {
            out.A({ ...pulse, seq: pulse.seq + n, tick: pulse.tick + 200 * n, wall: wall + 200 * n })
            out.B({ ...sample.streams.B[5 + n], wall: wall + 200 * n })
          }
          const foregroundChanged = !i && outcome === 'unknown-ack' ? null : Boolean(i && outcome === 'button-focus')
          return { text: JSON.stringify({ dispatched: true, foregroundChanged }) }
        }
        assert.doesNotMatch(code, /\.(?:invoke|click|setValue|activate|typeText)\(/)
        if (label.startsWith('Select')) return { text: JSON.stringify({ ...sample.request.windows[label.at(-1)], isOnScreen: true }) }
        if (label.startsWith('Retain')) return { text: '' }
        if (label.startsWith('Observe')) {
          if (outcome === 'foreground') out.A({ ...a.at(-1), seq: 5, foregroundHwnd: 9002, foregroundPid: 202 })
          if (outcome === 'bad-read' && label === 'Observe B middle') return { text: JSON.stringify(sample.before.B) }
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
    const run = () => (focus ? runFocus : runGuard05)({ cua, receipt, id, trackFixtures: list => tracked.push(list), recheck: async pid => {
      assert.ok([101, 202].includes(pid))
      if (outcome === 'prepared-busy') throw new Error('desktop active')
    } })
    if (['not-ready', 'unknown', 'lost-A', 'wrong-pid'].includes(outcome) || outcome.startsWith('prepared-')) {
      await assert.rejects(run, /A foreground not ready/)
      assert.equal(receipt[kind].setup.status, 'not-ready')
      assert.deepEqual(receipt[kind].launcher, { pid: process.pid, parentPid: process.ppid })
      if (outcome === 'not-ready') {
        assert.deepEqual(receipt[kind].streams.A[0].startup, a[0].startup)
        assert.deepEqual(JSON.parse(files.get(kind + '-A.jsonl').split('\n')[0]).startup, a[0].startup)
      }
      assert.deepEqual(receipt[kind].streams.A.map(e => e.foregroundHwnd), a.map(e => e.foregroundHwnd))
      assert.deepEqual(started, ['A'])
      assert.deepEqual(closed, ['A'])
      assert.deepEqual(programs, [])
      assert.ok(receipt[kind].closed && !files.has('guard05-request.json'))
      return
    }
    if (['success', 'late'].includes(outcome)) {
      await run()
      assert.deepEqual(receipt[kind].setup, { status: 'ready', baseline: sample.request.baseline })
      assert.equal(receipt[kind].streams.A.length, a.length + (button ? 9 : focus ? 2 : 0)) // one pulse after each action
      assert.ok(receipt.pngA && receipt.pngB && receipt[kind].after.B)
    } else await assert.rejects(run)
    if (outcome === 'B-open') assert.deepEqual(programs, [])
    if (outcome === 'stopped') assert.equal(receipt.guard05.result.report.outcome, 'yielded')
    const noAction = ['denied', 'same-process', 'foreground', 'B-open', 'read-focus', 'wrong-id'].includes(outcome)
    const both = focus && ['success', 'button-focus', 'lost-click', 'unsent', 'changed-pointer', 'timeout'].includes(outcome)
    assert.equal(calls.length, noAction ? 0 : both ? 2 : 1)
    if (focus) assert.equal(files.has('guard05-request.json'), false)
    assert.deepEqual(closed, ['B', 'A'])
    assert.deepEqual(tracked.map(list => list.length), prepared || shell ? [1, 2, 0] : [2, 0])
  })
}
