// Dedicated operator setup. The unattended and guarded protocols never accept a preparation gesture.
import assert from 'node:assert/strict'

export const clickLimit = 90_000
export const preparedLimit = clickLimit + 6000
const positive = x => Number.isSafeInteger(x) && x > 0

// Inspect the entire original stream, including the time before the click. Never trim a loss of foreground.
export function preparedBaseline(id, a, events, now) {
  assert.match(id, /^rc4-[0-9a-f]{8}-[0-9a-f]{4}$/)
  assert.ok(a.title === 'D5A ' + id && positive(a.hwnd) && positive(a.pid) && a.windowId === String(a.hwnd))
  const shown = events.filter(e => e.field === 'ready' && e.via === 'Shown')
  assert.equal(shown.length, 1)
  const ready = shown[0], button = ready.prepareHwnd
  assert.ok(ready.hwnd === a.hwnd && positive(button) && button !== a.hwnd, 'missing preparation control')
  let firstSeq, initial, pulse, down, up, click, firstStable, baseline
  let handoff = ready.foregroundHwnd !== a.hwnd, stableCount = 0
  for (const [i, e] of events.entries()) {
    assert.ok(e.role === 'A' && e.pid === a.pid && e.title === a.title && e.windowHwnd === a.hwnd)
    assert.ok(e.seq === i + 1 && positive(e.tick) && positive(e.wall) && (!i || e.tick >= events[i - 1].tick))
    assert.ok(positive(e.foregroundHwnd) && positive(e.foregroundPid), 'foreground unknown')
    if (e.seq >= ready.seq) {
      assert.ok(e.prepareHwnd === button && e.tick - (pulse ?? ready).tick < 1500, 'A rebuilt or monitoring gap')
      if (!click) assert.ok(e.tick - ready.tick < clickLimit, 'preparation click timed out')
      if (!baseline) assert.ok(e.tick - ready.tick < preparedLimit, 'preparation timed out')
    }
    const inFront = e.foregroundHwnd === a.hwnd
    if (inFront) {
      assert.equal(e.foregroundPid, a.pid)
      firstSeq ??= e.seq
    } else {
      initial ??= e
      assert.ok(!firstSeq && e.foregroundPid !== a.pid && e.foregroundHwnd === initial.foregroundHwnd && e.foregroundPid === initial.foregroundPid, 'A lost foreground or another window intervened')
    }
    if (e === ready || (e.field === 'focus' && e.via === 'GotFocus' && e.value === 'textA' && !down)) continue
    if (e.field === 'foreground' && e.via === 'Foreground') {
      assert.ok(handoff && inFront && e.seq > ready.seq && e.fromHwnd === ready.foregroundHwnd && e.toHwnd === a.hwnd && e.hwnd === a.hwnd)
      handoff = false
    } else if (e.field === 'pulse' && e.via === 'Sample') {
      assert.ok(e.seq > ready.seq && e.hwnd === a.hwnd && (!pulse || e.tick > pulse.tick))
      pulse = e
      if (inFront) assert.ok(!handoff, 'missing A foreground transition')
      if (click) {
        firstStable ??= e
        if (++stableCount >= 3 && e.tick - firstStable.tick >= 400 && e.tick - click.tick >= 3000 && e.wall - click.wall >= 3000)
          baseline ??= { firstSeq, clickSeq: click.seq, stableSeq: e.seq, tick: e.tick }
      }
    } else {
      assert.ok(e.seq > ready.seq && inFront && e.hwnd === button && !click, 'unexpected A event: ' + e.via)
      if (e.field === 'MouseDown' && e.via === 'MouseDown' && e.msg === 0x201 && !down) down = e
      else if (e.field === 'MouseUp' && e.via === 'MouseUp' && e.msg === 0x202 && down && !up) up = e
      else if (e.field === 'prepareA' && e.via === 'Click' && e.value === '1' && up) click = e
      else assert.fail('expected one left click on preparation button')
    }
  }
  if (now !== undefined) {
    const age = now - (pulse ?? ready).wall
    assert.ok(age >= 0 && age < 1500, 'A monitor stale')
    if (!click) assert.ok(now - ready.wall < clickLimit, 'preparation click timed out')
  }
  return baseline ?? null
}

// Unattended observation only. Never substitute an arbitrary foreground app for the shell.
export function shellBaseline(id, a, events, now) {
  assert.match(id, /^rc4-[0-9a-f]{8}-[0-9a-f]{4}$/)
  assert.ok(a.title === 'D5A ' + id && positive(a.hwnd) && positive(a.pid) && a.windowId === String(a.hwnd))
  const [ready] = events, startup = ready?.startup
  assert.ok(ready?.field === 'ready' && ready.via === 'Shown' && ready.hwnd === a.hwnd)
  assert.ok(startup?.shellDesktop === true && startup.showWithoutActivation === true &&
    startup.visibleStyle === true && startup.minimized === false, 'expected passive witness on shell desktop')
  const { beforeCreateHwnd: shellHwnd, beforeCreatePid: shellPid } = startup
  assert.ok(positive(shellHwnd) && positive(shellPid) && shellHwnd !== a.hwnd && shellPid !== a.pid)
  let first, previous = ready, result
  for (const [i, e] of events.entries()) {
    assert.ok(e.pid === a.pid && e.windowHwnd === a.hwnd && e.hwnd === a.hwnd && e.role === 'A' && e.title === a.title)
    assert.ok(e.seq === i + 1 && positive(e.tick) && positive(e.wall) && e.tick >= previous.tick && e.tick - previous.tick < 1500)
    assert.ok(e.shellHwnd === shellHwnd && e.foregroundHwnd === shellHwnd && e.foregroundPid === shellPid, 'shell foreground changed')
    if (!result) assert.ok(e.tick - ready.tick < 5000, 'shell setup timed out')
    if (i) {
      assert.ok(e.field === 'pulse' && e.via === 'Sample' && e.tick > previous.tick, 'unexpected witness event: ' + e.via)
      first ??= e
      if (i >= 3 && e.tick - first.tick >= 400) result ??= { stableSeq: e.seq, tick: e.tick, shellHwnd, shellPid }
    }
    previous = e
  }
  if (now !== undefined) assert.ok(now >= previous.wall && now - previous.wall < 1500, 'witness monitor stale')
  return result ?? null
}
