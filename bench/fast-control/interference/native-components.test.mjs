import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runNativeComponentProbe, offlineBatchBridge, buildCombinedSource } from './native-components.mjs'
import { evaluateRound } from './judge.mjs'

test('buildCombinedSource 提升 using 并块化命名空间且不改变可执行语句', () => {
  const s = buildCombinedSource(['using System.Text;\nnamespace Foo.Bar;\nclass A { public int X = 1; }\n'], 'namespace Extra { class B {} }')
  assert.ok(s.startsWith('using System;'))
  assert.ok(s.includes('using System.Text;'))
  assert.ok(!s.includes('namespace Foo.Bar;'))
  assert.ok(s.includes('namespace Foo.Bar {'))
})

let probePromise
const probe = () => probePromise ??= runNativeComponentProbe()

test('真实 WindowActivity 离线执行：A 活动不命中 B、一次 watch 多次触碰只出 1 条且被消耗、agent 来源区分、过期不提醒', async () => {
  const r = await probe()
  assert.equal(r.compileOk, true)
  // Only WindowActivity changed since v0.2.2. Keep the historical probe truthful and verify the new source too.
  const entry = 'upstream/computer-use/cua-windows/native/entry/'
  assert.deepEqual(r.baselineV022Match.files, {
    [entry + 'OperationPrepare.cs']: true, [entry + 'InputGap.cs']: true, [entry + 'WindowActivity.cs']: false,
  })
  // SHA-256 of the unmodified WindowActivity.cs from dsh-v0.4.0-rc.1 (Git blob 7bda2db8).
  assert.equal(r.sourcesSha256['WindowActivity.cs'], 'fb5541f5414b396ba1e010de4fddf92b4e307e4e27864a3f5fbd5ecd0dc672d1')
  const wa = r.windowActivity
  assert.equal(wa.aOnly.afterAExternalTake, 0)
  assert.equal(wa.aOnly.afterSelfDispatchTake, 0)
  assert.equal(wa.bMultiTouchAndTake.noticesAfterThreeHits, 1)
  assert.deepEqual(wa.bMultiTouchAndTake.sources, ['external-input'])
  assert.equal(wa.bMultiTouchAndTake.secondTakeCount, 0)
  assert.equal(wa.bMultiTouchAndTake.afterConsumedExternalTake, 0)
  assert.equal(wa.bMultiTouchAndTake.afterReobserveExternalTake, 1)
  assert.equal(wa.peerAgent.ownerNoticeSource, 'agent')
  assert.equal(wa.peerAgent.peerSelfNoticeCount, 0)
  assert.equal(wa.expiredWatch.expiredNoticeCount, 0)
  assert.equal(wa.readerKey.readerTakeFromOwnerQueue, 1)
  assert.equal(wa.readerKey.ownerTakeAfterReaderDrain, 0)
})

test('真实 OperationPrepare 离线执行：指针等待超时不否决、非指针不等、监听器抛错不否决、仅几何变化/取消拦截', async () => {
  const r = await probe()
  const op = r.operationPrepare
  assert.equal(op.pointerWaitTimeoutStillActs.performed, 1)
  assert.equal(op.pointerWaitTimeoutStillActs.frameWaitFlags[0], true)
  assert.ok(op.pointerWaitTimeoutStillActs.elapsedMs >= 150, '应真实等到 WaitLimit 超时，实际 ' + op.pointerWaitTimeoutStillActs.elapsedMs)
  assert.equal(op.nonPointerDoesNotWait.performed, 1)
  assert.equal(op.nonPointerDoesNotWait.frameWaitFlags[0], false)
  assert.ok(op.nonPointerDoesNotWait.elapsedMs < 200)
  assert.equal(op.listenerThrowStillDispatches.performed, 1)
  assert.equal(op.listenerThrowStillDispatches.loggedWarnings, 1)
  assert.ok(op.listenerThrowStillDispatches.elapsedMs < 1000)
  assert.equal(op.geometryChangedAfterWaitStops.performed, 0)
  assert.equal(op.geometryChangedAfterWaitStops.errorCode, 'WINDOW_CHANGED')
  assert.equal(op.cancellationDuringWaitStops.performed, 0)
  assert.equal(op.cancellationDuringWaitStops.cancelled, true)
})

test('真实 InputGapConfig：后台 PostMessage typeText 却套 UseSystemInput 全局 all 输入静默，释放与 setValue 不受其限', async () => {
  const r = await probe()
  assert.equal(r.typeTextTransport.usesPostMessageWMChar, true)
  assert.equal(r.typeTextTransport.usesSendInputInResolveType, false)
  const p = Object.fromEntries(r.inputGap.rows.map(x => [x.key, x.policy]))
  assert.deepEqual(p.typeText, { quietForMs: 500, maxWaitMs: 1000, events: 'All' })
  assert.deepEqual(p.scroll, { quietForMs: 500, maxWaitMs: 1000, events: 'All' })
  assert.equal(p.setValue, null)
  assert.equal(p.clickWindow, null)
  assert.equal(p.keyUp, null)
  assert.deepEqual(p.activate, { quietForMs: 1000, maxWaitMs: 4000, events: 'Keyboard' })
  assert.equal(p.showOff, null)
})

test('离线真实组件批内轨迹：外部触碰 B 后原生队列有 notice 但批内 Step2 Dispatch 未拦，Step2 后 Take 才拿到无时间戳通知', async () => {
  const r = await probe()
  const bt = r.windowActivity.batchTwoStep
  assert.equal(bt.step1OwnDispatchNotices, 0)
  assert.equal(bt.externalTouchClock, 1200)
  assert.equal(bt.step2DispatchClock, 1300)
  assert.equal(bt.takeAtBatchEndCount, 1)
  assert.equal(bt.takeAtBatchEnd[0].Source, 'external-input')
  assert.equal(Object.keys(bt.takeAtBatchEnd[0]).includes('Time') || Object.keys(bt.takeAtBatchEnd[0]).some(k => k.toLowerCase().includes('tick')), false)

  const bridge = offlineBatchBridge(bt)
  assert.equal(bridge.provenance.kind, 'offline-real-component')
  const v = evaluateRound(bridge)
  assert.equal(v.verdict, 'fail')
  assert.ok(v.findings.some(f => f.code === 'MISSED_STOP_IN_BATCH'))
  assert.equal(v.evidenceClass, '离线真实原生组件输出回放（非完整实机任务）')
})
