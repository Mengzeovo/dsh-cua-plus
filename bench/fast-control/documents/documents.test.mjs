import assert from 'node:assert/strict'
import test from 'node:test'
import { checkDocumentTask } from '../../../fast-control/documents/index.mjs'

test('D0/D1：同窗标签、未知顶层窗口、未验证后台能力均不能开始任务', () => {
  for (const kind of ['D0', 'D1']) {
    for (const [windowA, windowB, reason] of [
      ['w:1', 'w:1', 'SAME_WINDOW'],
      ['w:1', '', 'WINDOW_IDENTITY_UNKNOWN'],
      [undefined, 'w:2', 'WINDOW_IDENTITY_UNKNOWN'],
      ['w:1', 'w:2', 'BROWSER_BACKGROUND_UNSUPPORTED'],
    ]) {
      const report = checkDocumentTask({ kind, windowA, windowB })
      assert.equal(report.supported, false)
      assert.equal(report.reason, reason)
      assert.deepEqual(report.documents.map(d => d.status), Array(3).fill('not-started'))
    }
  }
  assert.equal(checkDocumentTask({ kind: 'D0', windowA: 'a', windowB: 'b', script: 'fake' }).reason, 'INVALID_DOCUMENT_TASK')
})
