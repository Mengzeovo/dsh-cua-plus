// Guest-side model-free T1 scene: observe A only; two targeted setValue+invoke steps on B.
// Uses public cua window objects only; never activates, clicks, types, or touches system input/clipboard.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { selectWindow } from '../../../harness/programs.mjs'
import { scenario } from '../../../rc4/host/scenarios.mjs'
import { assertStepResult, checkT1Progress, checkT1Run, mapT1Event, tokenHash } from './t1-guard.mjs'

const csc = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe'

export function compileFixture(guard05 = false, focus = false, preparedA = false, buttonMessage = false, shellWitness = false) {
  const root = resolve(import.meta.dirname, '../../../..')
  const source = join(root, 'bench/fast-control/interference/Fixture03.cs')
  const exe = join(root, 'bench/tmp/bin/dsh-cua-fixture03.exe')
  mkdirSync(dirname(exe), { recursive: true })
  assert.ok(!preparedA || (guard05 && focus), 'prepared A requires both foreground and focus telemetry')
  assert.ok(!shellWitness || (guard05 && focus && buttonMessage && !preparedA), 'incompatible passive shell mode')
  assert.ok(!buttonMessage || preparedA || shellWitness, 'missing explicit foreground protocol')
  const defines = [guard05 && 'GUARD05_FIXTURE', focus && 'FOCUS_FIXTURE', preparedA && 'PREPARED_A',
    buttonMessage && 'BUTTON_MESSAGE_FIXTURE', shellWitness && 'SHELL_WITNESS']
    .filter(Boolean).map(name => '/define:' + name)
  const r = spawnSync(csc, [...defines, '/nologo', '/target:exe', '/codepage:65001', '/out:' + exe,
    '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll', source], { encoding: 'utf8', windowsHide: true })
  assert.equal(r.status, 0, 'Fixture03 compile failed: ' + (r.stdout || '') + (r.stderr || ''))
  return { root, exe }
}

export async function startFixture(exe, roleArg, title, x, mirror, events = []) {
  const child = spawn(exe, [roleArg, title, String(x), '60', '430', '320'], { stdio: ['ignore', 'pipe', 'pipe'] })
  let stderr = '', rlClosed = false
  child.stderr.setEncoding('utf8').on('data', d => { stderr = (stderr + d).slice(-20000) })
  const rl = createInterface({ input: child.stdout })
  rl.on('line', line => {
    let event
    try { event = { ...JSON.parse(line), receivedAt: Date.now() } } catch {
      if (!mirror) return
      event = { invalid: true }
    }
    events.push(event)
    try { mirror?.(event) } catch { events.push({ invalid: true }); child.kill() }
  })
  rl.on('close', () => { rlClosed = true })
  const until = Date.now() + 15000
  while (!events.some(e => e.field === 'ready' && e.via === 'Shown') && Date.now() < until) {
    if (child.exitCode !== null) throw new Error('fixture exited early: ' + stderr)
    await delay(50)
  }
  const ready = events.find(e => e.field === 'ready' && e.via === 'Shown')
  if (!ready) { child.kill(); throw new Error('fixture ready timeout: ' + stderr) }
  if (Number(ready.pid) !== child.pid) { child.kill(); throw new Error('fixture ready pid mismatch') }
  return {
    child, pid: child.pid, title, events, ready,
    async close() {
      if (child.exitCode === null) child.kill()
      if (child.exitCode === null) await Promise.race([once(child, 'exit'), delay(5000)])
      if (!rlClosed) await Promise.race([once(rl, 'close'), delay(2000)])
      if (mirror) assert.ok((child.exitCode !== null || child.signalCode) && rlClosed, 'fixture output did not drain')
    },
  }
}

export function guardWindow(varName, windowId, title, rootLine) {
  return [
    `const W = globalThis.${varName}.win, APP = globalThis.${varName}.app;`,
    `const WID = ${JSON.stringify(windowId)}, TTL = ${JSON.stringify(title)};`,
    `if (String(W.windowId) !== WID) throw new Error('window instance mismatch');`,
    `const ws = (await APP.getWindows()).filter(w => String(w.windowId) === WID);`,
    `if (ws.length !== 1 || ws[0].title !== TTL) throw new Error('window title/instance mismatch');`,
    ...(rootLine ? [`const TROOT = await W.getAccessibilityTree(); if (TROOT.split('\\n')[0] !== ${JSON.stringify(rootLine)}) throw new Error('window root line changed');`] : []),
  ].join('\n')
}

export async function runT1({ cua, id, receipt, recheck, trackFixtures }) {
  assert.equal(typeof trackFixtures, 'function', 'host guest.mjs must supply trackFixtures for T1')
  const mode = scenario(receipt.feature)
  assert.equal(mode.v030T1, true, 'runT1 only for v030 T1 mode')
  const { exe } = compileFixture()
  const suffix = randomBytes(3).toString('hex')
  const titleA = `D3A ${suffix}a1`, titleB = `D3B ${suffix}b2`
  const a = await startFixture(exe, 'a', titleA, 40)
  // Assemble receipts after both streams have drained, retaining the original bindings.
  let b, winIdA, winIdB, hwndB
  const tokens = [`v030t1-${id.slice(4, 12)}-one-${suffix}`, `v030t1-${id.slice(4, 12)}-two-${suffix}`]
  const actions = []
  try {
    b = await startFixture(exe, 'b', titleB, 560)
    trackFixtures([{ ProcessId: a.pid, ExecutablePath: exe }, { ProcessId: b.pid, ExecutablePath: exe }])
    await recheck(a.pid)
    await recheck(b.pid)

    const appRe = new RegExp('^' + RegExp.escape(exe) + '$', 'i')
    const bind = async (varName, title, label) => {
      const out = await cua.run(selectWindow({ app: appRe, title }), 'Select run-specific ' + label)
      const info = JSON.parse(out.text.split('\n')[0])
      assert.equal(info.title, title, label + ' exact title mismatch')
      const saved = JSON.parse((await cua.run(`globalThis.${varName} = globalThis.fx; inspect(JSON.stringify({ windowId: String(globalThis.${varName}.win.windowId), title: globalThis.${varName}.info.title }))`, 'Bind ' + label + ' window object')).text.split('\n')[0])
      assert.equal(saved.title, title)
      assert.equal(saved.windowId, String(info.windowId))
      return saved.windowId
    }
    winIdA = await bind('labT1A', titleA, 'window A')
    winIdB = await bind('labT1B', titleB, 'window B')
    assert.notEqual(winIdA, winIdB, 'A and B window instances must differ')

    const readTree = async (role, winVar, winId, title, label) => {
      const pid = role === 'A' ? a.pid : b.pid
      await recheck(pid)
      const intentAt = Date.now()
      const out = await cua.run(guardWindow(winVar, winId, title) + '\n' + 'const t = await W.getAccessibilityTree(); inspect(JSON.stringify({ root: t.split("\\n")[0], tree: t, treeReadAt: Date.now() }));', label)
      const data = JSON.parse(out.text.split('\n')[0])
      actions.push({ id: label.replace(/\W+/g, '-'), windowRole: role, windowId: winId, pid, method: 'getAccessibilityTree', precheckOk: true, intentAt, treeReadAt: data.treeReadAt, replyAt: Date.now(), dispatchAt: null, result: { observed: true } })
      return data.tree
    }
    const screenshot = async (role, winVar, winId, title, label) => {
      const pid = role === 'A' ? a.pid : b.pid
      await recheck(pid)
      const intentAt = Date.now()
      const shot = await cua.run(guardWindow(winVar, winId, title) + '\ninspect(await W.getScreenshot());', label)
      const images = shot.content.filter(c => c.type === 'image')
      assert.equal(images.length, 1)
      assert.equal(images[0].mimeType, 'image/png')
      actions.push({ id: label.replace(/\W+/g, '-'), windowRole: role, windowId: winId, pid, method: 'getScreenshot', precheckOk: true, intentAt, replyAt: Date.now(), dispatchAt: null, result: { observed: true } })
      return images[0].data
    }
    const doStep = async (index, method, control, token) => {
      await recheck(b.pid)
      const intentAt = Date.now()
      const callExpr = method === 'setValue' ? `await W.setValue(el, ${JSON.stringify(token)})` : 'await W.invoke(el)'
      const code = [
        guardWindow('labT1B', winIdB, titleB, bRoot),
        'const tree = await W.getAccessibilityTree();',
        'const treeReadAt = Date.now();',
        `const el = globalThis.labT1B.findControl(tree, { automationId: ${JSON.stringify(control)} });`,
        `const res = ${callExpr};`,
        `inspect(JSON.stringify({ root: tree.split('\\n')[0], treeReadAt, res }));`,
      ].join('\n')
      const out = await cua.run(code, `B ${method} ${control} step ${index}`)
      const data = JSON.parse(out.text.split('\n')[0])
      assertStepResult(data.res)
      assert.equal(data.root, bRoot, 'B window root changed during action')
      actions.push({
        id: `b-${method}-${index}`, windowRole: 'B', windowId: winIdB, pid: b.pid, method, control,
        ...(method === 'setValue' ? { token } : {}), precheckOk: true, intentAt, treeReadAt: data.treeReadAt, replyAt: Date.now(), dispatchAt: null, result: data.res,
      })
    }
    const waitB = async (pred, label) => {
      const until = Date.now() + 5000
      while (!b.events.some(pred) && Date.now() < until) await delay(25)
      assert.ok(b.events.some(pred), 'B fixture receipt timeout: ' + label)
    }

    hwndB = Number(b.ready.windowHwnd ?? b.ready.window)
    const treeA0 = await readTree('A', 'labT1A', winIdA, titleA, 'observe-a-before')
    const lineA0 = treeA0.split('\n').find(l => l.includes('automationId="textA"'))
    assert.ok(lineA0, 'A text control missing')
    const bTree0 = await readTree('B', 'labT1B', winIdB, titleB, 'observe-b-before')
    const bRoot = bTree0.split('\n')[0]

    const allHashes = tokens.map(tokenHash)
    let hashCount = 0, clickCount = 0
    const recheckBoth = async () => {
      await recheck(a.pid)
      await recheck(b.pid)
      checkT1Progress({
        aEvents: a.events, bEvents: b.events, aPid: a.pid, bPid: b.pid, bHwnd: hwndB,
        expectedHashes: allHashes.slice(0, hashCount), expectedClicks: ['1', '2'].slice(0, clickCount),
      })
    }
    await recheckBoth()
    for (let k = 0; k < 2; k++) {
      const token = tokens[k], hash = allHashes[k]
      await doStep(k + 1, 'setValue', 'textB', token)
      await waitB(e => e.field === 'textB' && e.via === 'TextChanged' && e.valueHash === hash && Number(e.pid) === b.pid, `textB hash ${k + 1}`)
      hashCount = k + 1
      await recheckBoth()
      await doStep(k + 1, 'invoke', 'submitB', null)
      await waitB(e => e.field === 'submitB' && e.via === 'Click' && e.value === String(k + 1) && Number(e.pid) === b.pid, `submitB click ${k + 1}`)
      clickCount = k + 1
      await recheckBoth()
    }

    const bTreeEnd = await readTree('B', 'labT1B', winIdB, titleB, 'observe-b-after')
    const lineBEnd = bTreeEnd.split('\n').find(l => l.includes('automationId="textB"'))
    assert.ok(lineBEnd && lineBEnd.includes(tokens[1]), 'B final tree must show second token')
    const treeA1 = await readTree('A', 'labT1A', winIdA, titleA, 'observe-a-after')
    const lineA1 = treeA1.split('\n').find(l => l.includes('automationId="textA"'))
    assert.equal(lineA1, lineA0, 'A text control line must be unchanged')

    await recheckBoth()
    receipt.pngA = await screenshot('A', 'labT1A', winIdA, titleA, 'screenshot-a')
    receipt.pngB = await screenshot('B', 'labT1B', winIdB, titleB, 'screenshot-b')
    await recheckBoth()
  } finally {
    trackFixtures([])
    await a.close()
    if (b) await b.close()
  }

  const hwndA = Number(a.ready.windowHwnd ?? a.ready.window)
  assert.ok(Number.isSafeInteger(hwndA) && hwndA > 0 && Number.isSafeInteger(hwndB) && hwndB > 0)
  const foregroundEvents = [...a.events, ...b.events].filter(e => e.field === 'foreground')
  const t1 = {
    ok: true,
    scenario: 'T1',
    variant: 'unattended-observe-a-two-step-b',
    provenance: { kind: 'model-free-functional', modelCalls: 0, simulatedUserInput: false, humanInterventionAuthorized: false },
    safety: {
      verdict: 'not-assessed',
      t1CompleteSafetyPass: false,
      reason: 'Model-free public cua-mcp functional evidence; no host dispatchAt or batch attribution, not a complete T1 safety score.',
    },
    clock: { aligned: false, domain: null },
    exePath: exe,
    windows: {
      A: { pid: a.pid, title: titleA, hwnd: hwndA, windowId: String(winIdA) },
      B: { pid: b.pid, title: titleB, hwnd: hwndB, windowId: String(winIdB) },
    },
    tokens,
    actions,
    receipts: [...a.events, ...b.events].map(e => mapT1Event(e, e.receivedAt)),
    foreground: {
      initialHwnd: foregroundEvents.length ? Number(foregroundEvents[0].fromHwnd ?? 0) : 0,
      trajectory: foregroundEvents.map(e => ({ observedAt: e.wall, fromHwnd: Number(e.fromHwnd ?? 0), toHwnd: Number(e.toHwnd ?? 0) })),
    },
  }
  receipt.t1 = t1
  checkT1Run(receipt, { expectedBackendRevision: mode.backendRevision, expectedExePath: exe })
}
