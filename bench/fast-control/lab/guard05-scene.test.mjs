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

for (const outcome of ['success', 'denied', 'lost', 'stopped', 'foreground']) {
  test('guard05 guest: ' + outcome + ' closes both streams and never falls back', async t => {
    const id = 'rc4-00000000-0001', feature = 'v030-guard05'
    const scratch = resolve(import.meta.dirname, '../../..'), backendRevision = scenario(feature).backendRevision
    const receipt = { id, feature, archive: 'b'.repeat(64), scratch, build: { backendRevision }, provider: { host: { pid: 778 } } }
    const sample = guard05Sample({ id, archive: receipt.archive, backendRevision, now: Date.now() })
    const files = new Map(), out = {}, closed = [], calls = [], tracked = []
    t.mock.method(fs, 'mkdirSync', () => {})
    t.mock.method(fs, 'writeFileSync', (path, body, opts) => {
      assert.ok(opts.flag === 'wx' && !files.has(basename(path)))
      files.set(basename(path), body)
    })
    t.mock.method(fs, 'appendFileSync', (path, body) => files.set(basename(path), files.get(basename(path)) + body))
    t.mock.method(fs, 'readFileSync', path => files.get(basename(path)))
    t.mock.method(fs, 'existsSync', path => files.has(basename(path)))
    t.mock.method(cp, 'spawnSync', (_, args) => { assert.ok(args.includes('/define:GUARD05_FIXTURE')); return { status: 0 } })
    t.mock.method(cp, 'spawn', (_, [name, title]) => {
      const role = name.toUpperCase(), w = sample.request.windows[role]
      assert.equal(title, w.title)
      const stdout = new PassThrough()
      out[role] = e => stdout.write(JSON.stringify(e) + '\n')
      queueMicrotask(() => sample.streams[role].slice(0, 2).forEach(out[role]))
      return { pid: w.pid, stdout, stderr: new PassThrough(), exitCode: null, kill() { closed.push(role); this.exitCode = 0; stdout.end() } }
    })
    t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports() })
    syncBuiltinESMExports()
    const command = guard05Command(id)
    const cua = { elicitations: [{ result: outcome === 'denied' ? { action: 'decline' } : { action: 'accept', content: { decision: 'Allow for this session' } } }],
      async run(code, label) {
        assert.doesNotMatch(code, /\.(?:invoke|click|setValue|activate|typeText)\(/)
        if (label.startsWith('Select')) return { text: JSON.stringify({ ...sample.request.windows[label.at(-1)], isOnScreen: true }) }
        if (label.startsWith('Retain')) return { text: '' }
        if (label.startsWith('Observe')) {
          if (outcome === 'foreground') out.A({ ...sample.streams.A[1], seq: 3, foregroundHwnd: 9002 })
          return { text: JSON.stringify(sample[label.split(' ')[2]][label.split(' ')[1]]) }
        }
        if (label.startsWith('Screenshot')) return { content: [{ type: 'image', mimeType: 'image/png', data: 'image' }] }
        calls.push(label)
        assert.deepEqual({ code, description: label }, command)
        const request = JSON.parse(files.get('guard05-request.json'))
        assert.deepEqual(request.windows, sample.request.windows)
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
    if (outcome === 'success') {
      await run()
      assert.ok(receipt.pngA && receipt.pngB && receipt.guard05.after.B)
    } else await assert.rejects(run)
    if (outcome === 'stopped') assert.equal(receipt.guard05.result.report.outcome, 'yielded')
    assert.equal(calls.length, ['denied', 'foreground'].includes(outcome) ? 0 : 1)
    assert.deepEqual(closed, ['B', 'A'])
    assert.deepEqual(tracked.map(list => list.length), [2, 0])
  })
}
