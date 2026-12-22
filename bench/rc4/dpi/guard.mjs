import assert from 'node:assert/strict'
import { target } from './png.mjs'

export function locate(shot) {
  assert.equal(shot.count, 1)
  assert.equal(shot.mime, 'image/png')
  const bytes = Buffer.from(shot.png, 'base64')
  assert.equal(bytes.toString('base64'), shot.png)
  return target(bytes, shot.width, shot.height)
}
function frame(w, event) {
  const { x, y, width, height } = w.bounds
  assert.ok([x, y, width, height].every(Number.isSafeInteger) && width > 0 && height > 0)
  assert.equal(w.isOnScreen, true)
  assert.match(w.windowId, /^[1-9][0-9]*$/)
  const values = event.value.split(',')
  const dpi = Number(values.pop())
  assert.ok(Number.isSafeInteger(dpi) && dpi > 0)
  assert.deepEqual(values, [w.windowId, ...[x, y, width, height].map(String)])
  return dpi
}
function delivered(result) {
  assert.equal(result.dispatched, true)
  assert.notEqual(result.foregroundChanged, true)
}
const pairs = events => events.map(e => [e.field, e.value])
const singleHit = [['down','Left'], ['up','Left'], ['hit','1']]
function hit(p, shot) {
  assert.deepEqual(p.click.point, locate(shot))
  delivered(p.click.result)
}
export function checkStable(p, scale) {
  assert.ok(Number.isSafeInteger(scale) && scale > 100, 'not a high DPI display')
  assert.deepEqual(p.after, p.before)
  assert.equal(frame(p.before, p.events[0]), 96, 'expected legacy DPI virtualization')
  assert.deepEqual(pairs(p.events), [['frame', p.events[0].value], ['ready', 'dpi-legacy'], ...singleHit])
  assert.equal(p.shots.length, 1)
  const [s] = p.shots
  hit(p, s)
  const { width, height } = p.before.bounds
  assert.ok(Math.max(width, height, s.width, s.height) < 2048 && Buffer.byteLength(s.png, 'base64') < 2097152, 'cannot exclude host resizing')
  assert.ok(width !== s.width || height !== s.height, 'no stable pixel mismatch observed')
}

export function checkChange(p) {
  assert.equal(p.before.windowId, p.after.windowId)
  assert.equal(p.before.title, p.after.title)
  assert.ok(p.after.bounds.width > p.before.bounds.width)
  const settled = p.events.at(-4)
  assert.equal(frame(p.before, p.events[0]), frame(p.after, settled))
  assert.deepEqual(pairs(p.events.slice(0, 3)), [['frame', p.events[0].value], ['ready','dpi-change'], ['invoke','resize']])
  assert.equal(settled.field, 'settled')
  assert.deepEqual(pairs(p.events.slice(-3)), singleHit)
  assert.equal(p.shots.length, 2)
  delivered(p.invoke)
  const { capture, stale } = p
  for (const op of [capture, stale]) {
    assert.ok(Number.isSafeInteger(op.start) && Number.isSafeInteger(op.end) && op.start <= op.end)
    assert.equal(op.result, undefined)
  }
  assert.match(capture.error, /WINDOW_CHANGED.*size (?:or display scale )?changed during capture/i)
  assert.match(stale.error, /WINDOW_CHANGED.*size or display scale changed.*before input/i)
  assert.ok(capture.end < settled.t && settled.t <= stale.start)
  const sizes = p.events.slice(3, -4)
  assert.ok(sizes.every(e => e.field === 'size' && Number.isSafeInteger(e.t) && Number(e.value) > p.before.bounds.width))
  assert.ok(sizes.some(e => capture.start < e.t && e.t < capture.end), 'no actual resize during capture')
  assert.deepEqual(stale.point, locate(p.shots[0]))
  hit(p, p.shots[1])
  assert.notDeepEqual(p.click.point, stale.point)
}

export const drags = [[[250,300],[750,700]], [[800,200],[200,800]], [[500,500],[520,480]]]
function outer(p, width, height) {
  assert.deepEqual(p.before, p.after)
  assert.equal(p.events[0].field, 'frame')
  frame(p.before, p.events[0])
  assert.equal(p.events[1].field, 'outer')
  assert.match(p.events[1].value, /^-?[0-9]+,-?[0-9]+,[0-9]+,[0-9]+$/)
  const [left, top, w, h] = p.events[1].value.split(',').map(Number)
  assert.deepEqual([w, h], [width, height])
  return [left, top]
}
export function checkDrag(p) {
  const [left, top] = outer(p, 800, 600)
  assert.deepEqual(pairs(p.events.slice(2, 3)), [['ready', 'drag']])
  assert.equal(p.shots.length, 3)
  assert.equal(p.drags.length, 3)
  assert.equal(p.events.length, 12)
  function error(point, value) {
    assert.match(value, /^-?[0-9]+,-?[0-9]+$/)
    const [x,y] = value.split(',').map(Number)
    const diff = [x - left - Math.round(point[0]*800/1000), y - top - Math.round(point[1]*600/1000)]
    assert.ok(diff.every(v => Math.abs(v) <= 10), `endpoint offset: ${diff}`)
    return diff
  }
  return p.drags.map(({ from, to, result }, i) => {
    locate(p.shots[i])
    delivered(result)
    assert.deepEqual([from, to], drags[i])
    const events = p.events.slice(3 + 3*i, 6 + 3*i)
    assert.deepEqual(events.map(e => e.field), ['down', 'moves', 'up'])
    assert.match(events[1].value, /^[1-9][0-9]*$/)
    return { down: error(from, events[0].value), up: error(to, events[2].value) }
  })
}

export const sizes = [[480,360],[1024,768],[1600,1000]]
export function checkScreens(windows) {
  assert.equal(windows.length, sizes.length)
  windows.forEach((p,i) => {
    outer(p, ...sizes[i])
    assert.deepEqual(pairs(p.events.slice(2)), [['ready','forms-dpi']])
    assert.equal(p.shots.length, 5)
    let last = -1
    for (const shot of p.shots) {
      assert.ok(Number.isSafeInteger(shot.start) && Number.isSafeInteger(shot.end) && shot.start < shot.end)
      assert.ok(shot.start > last, 'overlap or repeated shot')
      last = shot.end
      locate(shot)
    }
  })
}

// Only validates this scene. The shared runner separately verifies the host, build, grants and cleanup.
export function analyzeDpi(receipt) {
  assert.ok(['plus-dpi', 'v022-dpi'].includes(receipt.feature), 'feature mismatch')
  const { id, windows } = receipt.dpi
  assert.match(id, /^rc4-[0-9a-f]{8}-[0-9a-f]{4}$/)
  assert.equal(id, receipt.id, 'run id mismatch')
  assert.ok(windows.length >= 6 && windows.length <= 9, 'incomplete DPI run')
  const titles = new Set()
  windows.forEach((p, i) => {
    const mode = i < 3 ? 'forms-dpi' : i === 3 ? 'drag' : i === 4 ? 'dpi-change' : 'dpi-legacy'
    assert.match(p.before.title, new RegExp(`^dsh-cua ${mode} [a-f0-9]{6}$`))
    assert.ok(p.tree.includes(p.before.title) && p.tree.includes('automationId="canvas1"'))
    assert.ok(!titles.has(p.before.title)); titles.add(p.before.title)
    assert.ok(Number.isSafeInteger(p.pid) && p.pid > 0)
    assert.ok(receipt.samples.some(s => s.fixtures.length === 1 && s.fixtures[0].ProcessId === p.pid))
    for (const s of p.shots) assert.ok(Number.isSafeInteger(s.start) && s.end >= s.start)
  })
  checkScreens(windows.slice(0, 3))
  const offsets = checkDrag(windows[3])
  const change = windows[4]
  checkChange(change)
  assert.ok(change.shots[0].end <= change.capture.start && change.stale.end <= change.shots[1].start)
  assert.ok(change.events.at(-3).t >= change.shots[1].end, 'input before recovery observation')
  const stable = windows.at(-1)
  const controls = windows.slice(5, stable.click ? -1 : undefined)
  const scale = receipt.environment.scalePercent
  assert.ok(Number.isSafeInteger(scale) && scale > 100, 'no high DPI display')
  for (const p of controls) {
    assert.deepEqual(p.before, p.after)
    assert.equal(frame(p.before, p.events[0]), 96)
    assert.deepEqual(pairs(p.events), [['frame', p.events[0].value], ['ready','dpi-legacy']])
    assert.equal(p.shots.length, 1)
    locate(p.shots[0])
    assert.equal(p.shots[0].width, p.before.bounds.width)
    assert.equal(p.shots[0].height, p.before.bounds.height)
  }
  if (stable.click) {
    checkStable(stable, receipt.environment.scalePercent)
    assert.ok(stable.events.at(-3).t >= stable.shots[0].end)
  } else assert.equal(controls.length, 4, 'incomplete stable control set')
  const during = change.events.filter(e => e.field === 'size' && change.capture.start < e.t && e.t < change.capture.end)
  return {
    covered: Boolean(stable.click),
    screens: windows.slice(0,3).map(p => ({ outer: p.events[1].value, count: p.shots.length, pixels: [p.shots[0].width, p.shots[0].height] })),
    drag: offsets,
    resize: { during: during.length, rejected: change.stale.point, recovered: change.click.point },
    controls: controls.map(p => ({ visible: p.before.bounds, pixels: [p.shots[0].width, p.shots[0].height] })),
    stable: stable.click ? { visible: stable.before.bounds, pixels: [stable.shots[0].width, stable.shots[0].height], point: stable.click.point } : null,
  }
}

export function checkDpi(receipt) {
  const parts = analyzeDpi(receipt)
  if (receipt.dpi.parts) assert.deepEqual(receipt.dpi.parts, parts)
  assert.ok(parts.covered && parts.stable, 'no stable pixel mismatch observed')
  return { offsets: parts.drag, ...parts.stable }
}
