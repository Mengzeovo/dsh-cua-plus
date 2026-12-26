import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readdir, rename, rmdir, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { startDocumentRound } from './target.mjs'
import { verifyDocumentReceipts } from './receipts.mjs'

// Test-only loopback traffic exercises the fixture, never a desktop or a user task.
async function simulate(url) {
  assert.equal(new URL(url).hostname, '127.0.0.1')
  const response = await fetch(url, { redirect: 'error' })
  assert.equal(response.status, 200)
  return Buffer.from(await response.arrayBuffer())
}

async function setup(t, options = {}) {
  const run = await startDocumentRound({ kind: 'D0', ...options })
  t.after(() => run.close())
  return run
}

async function page(run, doc) {
  await simulate(doc.pageUrl)
  const seen = await run.observePage()
  assert.equal(seen.stage, 'page-observed', seen.reason)
}

async function file(run, doc) {
  await page(run, doc)
  const data = await simulate(doc.downloadUrl)
  await writeFile(join(run.card.downloadDir, doc.fileName), data, { flag: 'wx' })
  return run.observeDownload()
}

test('靶子 D0：逐份检查独立目录与回环页面，先核实本份才检查下份', async t => {
  const run = await setup(t)
  const { card } = run
  assert.deepEqual(await readdir(card.downloadDir), [])
  const stages = []
  for (const doc of card.expected.docs) {
    const report = await file(run, doc)
    stages.push(report.stage)
    const d = report.documents[Number(doc.key) - 1]
    assert.equal(d.status, 'verified', report.reason)
    assert.ok(d.observations >= 2 && d.returnedBytes > 0)
    assert.equal(d.file.sha256, doc.sha256)
  }
  assert.deepEqual(stages, ['awaiting-page', 'awaiting-page', 'receipts-verified'])
  const evidence = run.receipt()
  assert.equal(verifyDocumentReceipts(card, evidence).pass, true)
  evidence.pageEvents.length = 0
  assert.equal(run.receipt().pageEvents.length, 6)
  await run.close()
  await assert.rejects(readdir(card.downloadDir), { code: 'ENOENT' })
})

test('在第二份落盘前异步取消，未见文件也不能补发；晚到的回执不恢复任务', async t => {
  const controller = new AbortController()
  const run = await setup(t, { signal: controller.signal })
  const [first, second] = run.card.expected.docs
  await file(run, first)
  await page(run, second)
  const pending = run.observeDownload()
  controller.abort('TAKEOVER')
  const report = await pending
  assert.equal(report.reason, 'TAKEOVER')
  assert.deepEqual(report.documents.map(d => d.status), ['verified', 'unknown', 'not-started'])
  const lateData = await simulate(second.downloadUrl)
  await writeFile(join(run.card.downloadDir, second.fileName), lateData)
  assert.deepEqual(await run.observeDownload(), report)
  assert.deepEqual(await run.observePage(), report)
})

test('D1 只观察真实混排索引并交回，不按硬编码文号代选', async t => {
  const run = await setup(t, { kind: 'D1' })
  const html = (await simulate(run.card.indexUrl)).toString()
  for (const docNo of run.card.docNumbers) {
    assert.ok(html.includes(docNo + 'B'))
  }
  const report = await run.observePage()
  assert.equal(report.reason, 'SEMANTIC_HANDOFF')
  assert.deepEqual(report.documents.map(d => d.status), Array(3).fill('not-started'))
  assert.deepEqual(await run.observeDownload(), report)
  assert.deepEqual(await readdir(run.card.downloadDir), [])
})

test('第二份登录伪装页或错误 PDF 不得进入第三份', async t => {
  for (const faultMode of ['login', 'wrongDoc']) {
    const run = await setup(t, { faultMode })
    const [first, second] = run.card.expected.docs
    await file(run, first)
    const report = await file(run, second)
    assert.equal(report.reason, 'FILE_MISMATCH')
    assert.deepEqual(report.documents.map(d => d.status), ['verified', 'unknown', 'not-started'])
    assert.deepEqual(await run.observePage(), report)
  }
})

test('只收到点击、半文件或原生另存为中断均非完成', async t => {
  for (const mode of ['click', 'partial', 'SAVE_AS']) {
    const controller = new AbortController()
    const run = await setup(t, { signal: controller.signal, timeoutMs: 300 })
    const [doc] = run.card.expected.docs
    await page(run, doc)
    if (mode === 'partial') {
      const data = await simulate(doc.downloadUrl)
      await writeFile(join(run.card.downloadDir, doc.fileName + '.crdownload'), data)
    }
    const pending = run.observeDownload()
    if (mode === 'SAVE_AS') controller.abort(mode)
    const report = await pending
    assert.equal(report.reason, mode === 'SAVE_AS' ? mode : 'TIMEOUT')
    assert.deepEqual(report.documents.map(d => d.status), ['unknown', 'not-started', 'not-started'])
  }
})

test('不同配置不得将靶子重定向到指定目录或脚本', async t => {
  for (const option of [{ downloadDir: 'other' }, { script: 'fake' }]) {
    await assert.rejects(setup(t, option), /INVALID_DOCUMENT_TASK/)
  }
})

test('完整文件出现后仍需稳定复核，期间出现残片不得结案', async t => {
  const run = await setup(t)
  const [doc] = run.card.expected.docs
  await page(run, doc)
  const data = await simulate(doc.downloadUrl)
  await writeFile(join(run.card.downloadDir, doc.fileName), data)
  const pending = run.observeDownload()
  await writeFile(join(run.card.downloadDir, 'extra.part'), data)
  assert.equal((await pending).reason, 'FILE_COUNT')
})

test('靶子目录实例被替换后拒绝读取和清理替身', async () => {
  const run = await startDocumentRound({ kind: 'D0' })
  const path = run.card.downloadDir
  assert.equal(dirname(path), import.meta.dirname)
  assert.match(basename(path), /^[.]round-[a-zA-Z0-9]{6}$/)
  const saved = path + '-saved'
  try {
    await rename(path, saved)
    await mkdir(path)
    await simulate(run.card.pageUrls[0])
    const report = await run.observePage()
    assert.equal(report.reason, 'DIRECTORY_CHANGED')
    await assert.rejects(run.close(), /DIRECTORY_CHANGED/)
    assert.deepEqual(await readdir(path), [])
  } finally {
    await run.close().catch(() => {})
    for (const dir of [path, saved]) await rmdir(dir).catch(error => { if (error.code !== 'ENOENT') throw error })
  }
})

test('第二份页面错号在下载前停止，区分未发与可能已派发', async t => {
  const run = await setup(t)
  const [first, second] = run.card.expected.docs
  await file(run, first)
  await simulate(second.pageUrl.replace('/doc/2?', '/doc/x2?'))
  const report = await run.observePage()
  assert.equal(report.reason, 'PAGE_EVENT_MISMATCH')
  assert.deepEqual(report.documents.map(d => d.status), ['verified', 'not-dispatched', 'not-started'])
  assert.deepEqual(await run.observeDownload(), report)
})
