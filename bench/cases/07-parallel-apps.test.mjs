// 用例 7：两个连接同时操作两个应用。
// 两个 cua-mcp 连接各自控制一个窗口（WinForms、WPF），各做 10 次 setValue。先依次跑、再同时跑，
// 比较总耗时：DSH 的辅助程序让所有连接的桌面操作排同一个队，同时跑能省多少，就看这个比值。
// 分两种情况：两个连接共用一个 Harness home，和各用各的 home。
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { startNativeFixture } from '../harness/native-fixture.mjs'
import { openFixtureWindow } from '../harness/fixture-window.mjs'
import { connectCua } from '../harness/dsh-mcp.mjs'
import { skipIfLocked } from '../harness/desktop.mjs'
import { record, stats } from '../harness/results.mjs'
import { dshHome } from '../harness/paths.mjs'

const N = 10
const skip = skipIfLocked()

const fill = prefix => [
  "const tree = await fx.win.getAccessibilityTree(); const id = fx.findControl(tree, { automationId: 'text1' });",
  'const ops = []; const t0 = performance.now();',
  `for (let i = 1; i <= ${N}; i++) { const t = performance.now(); await fx.win.setValue(id, ${JSON.stringify(prefix)} + i); ops.push(Math.round(performance.now() - t)); }`,
  'inspect(JSON.stringify({ totalMs: Math.round(performance.now() - t0), ops }));',
].join('\n')
const parse = run => JSON.parse(run.text.split('\n').find(l => l.startsWith('{')))

for (const homes of ['shared', 'separate']) describe(`两个连接、两个窗口 · home ${homes === 'shared' ? '共用' : '分开'}`, { skip }, () => {
  const sides = [
    { name: 'winforms', mode: 'forms-dpi', position: { x: 80, y: 120 } },
    { name: 'wpf', mode: 'wpf', position: { x: 700, y: 120 } },
  ]
  before(async () => {
    for (const side of sides) {
      side.cua = await connectCua({ allowApps: [/dsh-cua-fixture/i], home: homes === 'shared' ? dshHome : `${dshHome}-${side.name}` })
      ;({ fixture: side.fixture } = await openFixtureWindow(side.cua, () => startNativeFixture({ mode: side.mode, position: side.position }), { automationId: 'text1' }, { app: /dsh-cua-fixture\.exe$/i }))
    }
  })
  after(async () => {
    for (const side of sides) { await side.fixture?.close(); await side.cua?.close() }
  })

  test(`各做 ${N} 次 setValue：依次跑和同时跑都全部生效，记录总耗时`, async () => {
    const t1 = performance.now()
    const sequential = []
    for (const side of sides) sequential.push(parse(await side.cua.run(fill(`seq-${side.name}-`), 'Sequential fill', 300_000)))
    const sequentialMs = performance.now() - t1
    const seqOk = await Promise.all(sides.map(s => s.fixture.waitFor('text1', `seq-${s.name}-${N}`)))

    const t2 = performance.now()
    const parallel = (await Promise.all(sides.map(s => s.cua.run(fill(`par-${s.name}-`), 'Parallel fill', 300_000)))).map(parse)
    const parallelMs = performance.now() - t2
    const parOk = await Promise.all(sides.map(s => s.fixture.waitFor('text1', `par-${s.name}-${N}`)))

    await record(`07-parallel-${homes}`, {
      homes,
      n: N, sequentialMs: Math.round(sequentialMs), parallelMs: Math.round(parallelMs), ratio: Math.round(parallelMs / sequentialMs * 100) / 100,
      sequential: sides.map((s, i) => ({ side: s.name, totalMs: sequential[i].totalMs, op: stats(sequential[i].ops) })),
      parallel: sides.map((s, i) => ({ side: s.name, totalMs: parallel[i].totalMs, op: stats(parallel[i].ops) })),
    })
    assert.deepEqual(seqOk, sides.map(s => `seq-${s.name}-${N}`))
    assert.deepEqual(parOk, sides.map(s => `par-${s.name}-${N}`))
  })
})