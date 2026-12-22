import test from 'node:test'
import assert from 'node:assert/strict'
import { crc32, deflateSync } from 'node:zlib'
import { target } from './png.mjs'
import { checkStable, checkChange, checkDrag, checkScreens, analyzeDpi, checkDpi } from './guard.mjs'

// Synthetic RGB test card, not evidence from the guest.
function image(left = 39, width = 80, height = 64) {
  function chunk(name, payload) {
    const part = Buffer.concat([Buffer.from(name), payload])
    const b = Buffer.alloc(12 + payload.length)
    b.writeUInt32BE(payload.length); part.copy(b, 4); b.writeUInt32BE(crc32(part), b.length - 4)
    return b
  }
  const header = Buffer.from('00000050000000400802000000', 'hex')
  header.writeUInt32BE(width); header.writeUInt32BE(height, 4)
  const pixels = Buffer.alloc((width*3+1) * height)
  for (let y = 21; y < 45; y++) for (let x = left; x < left + 24; x++) pixels.writeUIntBE(0xff00ff, (width*3+1)*y + 1 + 3*x, 3)
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))])
}
test('finds the painted square from decoded pixels, not window-relative coordinates', () => {
  assert.deepEqual(target(image(), 80, 64), [51, 33])
  assert.throws(() => target(image().subarray(0, -5), 80, 64))
  assert.throws(() => target(image(), 79, 64))
  const corrupt = image(); corrupt[44] ^= 1
  assert.throws(() => target(corrupt, 80, 64))
})

function card() {
  const win = { windowId: '73', title: 'dsh-cua dpi-legacy aaf912', isOnScreen: true, bounds: { x: 140, y: 140, width: 81, height: 64 } }
  const events = [['frame', '73,140,140,81,64,96'], ['ready','dpi-legacy'], ['down','Left'], ['up','Left'], ['hit','1']]
    .map(([field, value]) => ({ field, value }))
  return { before: win, after: structuredClone(win), events, click: { point: [51,33], result: { dispatched: true } },
    shots: [{ width: 80, height: 64, count: 1, mime: 'image/png', png: image().toString('base64') }] }
}
test('requires a real dimension mismatch, unchanged window and exactly one image-directed hit', () => {
  checkStable(card(), 150)
  assert.throws(() => checkStable(card(), 100))
  for (const corrupt of [
    p => { p.after.windowId = '74' }, p => { p.after.bounds.width++ },
    p => { p.before.bounds.width = p.after.bounds.width = 80; p.events[0].value = '73,140,140,80,64,96' },
    p => { p.events.push(p.events.at(-1)) }, p => { p.events.at(-1).field = 'miss' },
    p => { p.click.point = [72,33] }, p => { p.click.result.dispatched = false },
    p => { p.before.bounds.width = p.after.bounds.width = 2200; p.events[0].value = '73,140,140,2200,64,96' },
  ]) { const p = card(); corrupt(p); assert.throws(() => checkStable(p, 150)) }
})

function changed() {
  const p = card()
  p.before.title = p.after.title = 'dsh-cua dpi-change 00aa1f'
  p.after.bounds.width = 98
  p.events.splice(1, 1, { field: 'ready', value: 'dpi-change' }, { field: 'invoke', value: 'resize' },
    { field: 'size', value: '91', t: 102 }, { field: 'settled', value: '73,140,140,98,64,96', t: 120 })
  p.shots.push({ ...p.shots[0], png: image(13).toString('base64') })
  p.click.point = [25,33]
  p.invoke = { dispatched: true }
  p.capture = { start: 101, end: 108, error: 'WINDOW_CHANGED: The window size changed during capture; capture the window again' }
  p.stale = { start: 125, end: 126, point: [51,33], error: 'WINDOW_CHANGED: The window size or display scale changed; read fresh state before input' }
  return p
}
test('rejects absent in-flight resize, unrelated errors, stale hits and wrong recovery pixels', () => {
  checkChange(changed())
  for (const corrupt of [
    p => { p.events[3].t = 120 }, p => { p.capture.error = 'SCREENSHOT_TIMEOUT' },
    p => { p.stale.error = 'PERMISSION_DENIED' }, p => { p.stale.result = { dispatched: true } },
    p => { p.events.splice(4, 0, { field: 'down', value: 'Left' }) }, p => { p.stale.point = [25,33] },
    p => { p.after.windowId = '47' }, p => { p.click.point = [51,33] },
  ]) { const p = changed(); corrupt(p); assert.throws(() => checkChange(p)) }
})

function dragCard() {
  const p = card()
  p.before.bounds = p.after.bounds = { x: 9, y: 0, width: 782, height: 591 }
  p.shots = Array(3).fill(p.shots[0])
  p.drags = [[[250,300],[750,700]], [[800,200],[200,800]], [[500,500],[520,480]]].map(([from,to]) => ({ from, to, result: { dispatched:true } }))
  p.events = [['frame','73,9,0,782,591,144'],['outer','0,0,800,600'],['ready','drag'],
    ['down','210,170'],['moves','1'],['up','600,420'], ['down','640,120'],['moves','2'],['up','160,480'],
    ['down','400,300'],['moves','3'],['up','416,288']].map(([field,value]) => ({ field, value }))
  return p
}

test('08 uses all three exact drags with movement and ten-pixel inclusive per-axis limits', () => {
  const p = dragCard()
  checkDrag(p)
  for (const corrupt of [
    q => { q.events[3].value = '211,170' }, q => { q.events[4].value = '0' }, q => { q.events.at(-1).value = '416,277' },
    q => { q.events[5].value = '600,' }, q => { q.drags.pop() }, q => { q.shots.pop() }, q => { q.events.push(q.events.at(-1)) },
  ]) { const q = structuredClone(p); corrupt(q); assert.throws(() => checkDrag(q)) }
})

function screenCards() {
  const windows = [[480,360],[1024,768],[1600,1000]].map(([width,height]) => {
    const p = card()
    p.before.bounds = p.after.bounds = { x: 0, y: 0, width, height }
    p.events = [['frame',`73,0,0,${width},${height},144`], ['outer',`0,0,${width},${height}`], ['ready','forms-dpi']]
      .map(([field,value]) => ({ field,value }))
    const png = image(39,width,height).toString('base64')
    p.shots = Array.from({ length: 5 }, (_, i) => ({ ...p.shots[0], width, height, png, start: i*10, end: i*10+5 }))
    return p
  })
  return windows
}

test('06 requires three actual outer sizes, each with five decodable target images', () => {
  const windows = screenCards()
  checkScreens(windows)
  assert.throws(() => checkScreens(windows.slice(0,2)))
  assert.throws(() => checkScreens([windows[0], windows[0], windows[2]]))
  const old = windows[0].shots[3]
  windows[0].shots[3] = windows[0].shots[2]
  assert.throws(() => checkScreens(windows), /overlap/)
  windows[0].shots[3] = { ...old, png: '' }
  assert.throws(() => checkScreens(windows))
  windows[0].shots.splice(3, 1)
  assert.throws(() => checkScreens(windows))
})

test('the public receipt gate rejects a wrong or incomplete run before counting coverage', () => {
  const id = 'rc4-1234abcd-1111'
  const receipt = { id, feature: 'plus-dpi', environment: { scalePercent: 150 }, dpi: { id, windows: [] } }
  assert.throws(() => checkDpi({ ...receipt, feature: 'builtin-native' }), /feature/)
  assert.throws(() => checkDpi(receipt), /incomplete/)
  receipt.dpi.id = 'rc4-00000000-0000'
  assert.throws(() => checkDpi(receipt), /run id/)
})

test('four equal-size controls preserve the subresults but never satisfy the full DPI gate', () => {
  const id = 'rc4-1234abcd-1111'
  const windows = [...screenCards(), dragCard(), changed(), card(), card(), card(), card()]
  windows.forEach((p, i) => {
    p.pid = 200 + i
    const mode = p.events.find(e => e.field === 'ready').value
    p.before.title = p.after.title = `dsh-cua ${mode} 11111${i}`
    p.tree = p.before.title + ' automationId="canvas1"'
    if (i >= 5) {
      p.before.bounds.width = p.after.bounds.width = 80
      p.events[0].value = '73,140,140,80,64,96'
      p.events.length = 2
      delete p.click
    }
    if (i === 4) p.events.at(-3).t = 140
    if (i >= 3) p.shots = p.shots.map((s,j) => ({ ...s, start: 95 + j*35, end: 96 + j*35 }))
  })
  const samples = windows.map(p => ({ fixtures: [{ ProcessId: p.pid }] }))
  const g = { id, feature: 'plus-dpi', samples, environment: { scalePercent: 150 }, dpi: { id, windows } }
  const parts = analyzeDpi(g)
  assert.deepEqual(parts.screens.map(s => s.count), [5,5,5])
  assert.equal(parts.drag.length, 3)
  assert.equal(parts.resize.during, 1)
  assert.equal(parts.controls.length, 4)
  assert.equal(parts.covered, false)
  assert.equal(parts.stable, null)
  assert.throws(() => checkDpi(g), /no stable pixel mismatch/)
  g.environment.scalePercent = 'unknown'
  assert.throws(() => analyzeDpi(g))
  g.environment.scalePercent = '150'
  assert.throws(() => analyzeDpi(g))
})
