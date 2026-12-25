import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createWebTarget } from './web-target.mjs'
import { tokenHash } from './judge.mjs'

test('web-target 仅绑定 127.0.0.1 临时端口，页面带独立标记并收集回执（含哈希脱敏）', async () => {
  const target = createWebTarget({ runTag: 'test01' })
  try {
    const { port, url } = await target.listen(0)
    assert.equal(url, 'http://127.0.0.1:' + port)
    const htmlB = await (await fetch(url + '/win-b')).text()
    const htmlA = await (await fetch(url + '/win-a')).text()
    assert.ok(htmlB.includes('D3W-test01-B') && htmlA.includes('D3W-test01-A'))
    assert.ok(!/https?:\/\/(?!127\.0\.0\.1)/.test(htmlB), '页面不得引用外网资源')
    const h = tokenHash('D3-web-marker')
    const resp = await fetch(url + '/receipt', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pageRole: 'B', via: 'input', valueHash: h, valueLen: 13 }) })
    assert.equal(resp.status, 200)
    const mapped = target.judgeReceipts({ B: { hwnd: 202, windowId: '202' } })
    assert.equal(mapped.length, 1)
    assert.equal(mapped[0].windowRole, 'B')
    assert.equal(mapped[0].windowHwnd, 202)
    assert.equal(mapped[0].valueHash, h)
    assert.ok(Number.isFinite(mapped[0].observedAt))
  } finally { await target.close() }
})