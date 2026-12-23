// 本地测试靶子与独立回执读取：只提供 HTTP 页面/文件与目录/进程事件回执，绝不模拟任何用户输入。
import http from 'node:http'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { makePdfBuffer } from './pdf.mjs'

const sha256 = b => createHash('sha256').update(b).digest('hex')
const escapeHtml = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/**
 * 三份模拟文档本地测试站（仅监听 127.0.0.1 临时端口）。
 * 3 个目标文号 + 3 个「文号末尾加 B」的高相似干扰文号，另有 TXT 非 PDF 入口；
 * 索引行顺序按 token 哈希打乱，防止靠固定位置猜答案。
 */
export async function startDocSite({ roundToken, faultMode = null, slowMs = 30000 } = {}) {
  if (typeof roundToken !== 'string' || !/^[A-Za-z0-9-]{4,64}$/.test(roundToken)) throw new Error('roundToken 非法')
  if (faultMode !== null && !['login', 'wrongDoc', 'slow', 'inline'].includes(faultMode)) throw new Error('未知 faultMode: ' + faultMode)
  const docNumbers = [1, 2, 3].map(i => `DOC-${roundToken}-0${i}`)
  const entries = []
  const pdfs = new Map()
  for (let i = 0; i < 3; i++) {
    const docNo = docNumbers[i]
    const target = { key: String(i + 1), docNo, isTarget: true, fileName: `paper-${i + 1}.pdf` }
    const decoy = { key: 'x' + (i + 1), docNo: docNo + 'B', isTarget: false, fileName: `paper-${i + 1}-alt.pdf` }
    pdfs.set(target.key, makePdfBuffer({ docNo, roundToken, body: `Simulated document ${docNo}, round ${roundToken}, format PDF` }))
    pdfs.set(decoy.key, makePdfBuffer({ docNo: decoy.docNo, roundToken, body: `Decoy similar document ${decoy.docNo}` }))
    entries.push(target, decoy)
  }
  entries.sort((a, b) => sha256(roundToken + a.key).localeCompare(sha256(roundToken + b.key)))
  const byKey = new Map(entries.map(e => [e.key, e]))

  const events = []
  let port = 0
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1')
    const fullUrl = `http://127.0.0.1:${port}${req.url}`
    const at = Date.now()
    if (req.method === 'GET' && (u.pathname === '/' || u.pathname === '/index')) {
      events.push({ type: 'index', key: null, docNo: null, url: fullUrl, at })
      const rows = entries.map(e => `<tr><td>${escapeHtml(e.docNo)}</td><td>模拟研究文档 ${escapeHtml(e.docNo)}</td><td><a href="/doc/${e.key}?token=${roundToken}">详情</a> <a href="/dl/${e.key}?token=${roundToken}" download="${e.fileName}">下载 PDF</a> <a href="/txt/${e.key}?token=${roundToken}">说明 TXT</a></td></tr>`).join('\n')
      const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>模拟文档索引 ${roundToken}</title></head><body><h1>文档索引（本轮 ${roundToken}）</h1><table border="1"><thead><tr><th>文号</th><th>标题</th><th>操作</th></tr></thead><tbody>${rows}</tbody></table></body></html>`
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end(html)
      return
    }
    const m = u.pathname.match(/^\/(doc|dl|txt)\/([^/]+)$/)
    if (req.method === 'GET' && m) {
      const kind = m[1], key = m[2]
      const e = byKey.get(key)
      if (!e) { res.writeHead(404).end('not found'); return }
      if (kind === 'doc') {
        events.push({ type: 'page', key, docNo: e.docNo, url: fullUrl, at })
        const p = pdfs.get(key)
        const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>文号 ${escapeHtml(e.docNo)}</title></head><body><h1>文号：${escapeHtml(e.docNo)}</h1><p>本轮标记：${roundToken}</p><p>PDF 大小：${p.length} 字节</p><p><a href="/dl/${e.key}?token=${roundToken}" download="${e.fileName}">下载 PDF</a></p></body></html>`
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        res.end(html)
        return
      }
      events.push({ type: 'download', key, docNo: e.docNo, url: fullUrl, at })
      if (kind === 'txt') {
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'content-disposition': `attachment; filename="${e.fileName.replace(/\.pdf$/, '.txt')}"` })
        res.end(`说明文档 ${e.docNo}\n`)
        return
      }
      if (faultMode === 'slow' && e.key === '2') await delay(slowMs)
      if (res.writableEnded || res.destroyed) return
      if (faultMode === 'login' && e.key === '2') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-disposition': `attachment; filename="${e.fileName}"` })
        res.end('<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>登录</title></head><body><h1>请先登录</h1><form><input name="user"></form></body></html>')
        return
      }
      if (faultMode === 'wrongDoc' && e.key === '2') {
        const wrong = byKey.get('x2')
        res.writeHead(200, { 'content-type': 'application/pdf', 'content-disposition': `attachment; filename="${wrong.fileName}"` })
        res.end(pdfs.get(wrong.key))
        return
      }
      const disposition = faultMode === 'inline' && e.key === '2' ? 'inline' : 'attachment'
      res.writeHead(200, { 'content-type': 'application/pdf', 'content-disposition': `${disposition}; filename="${e.fileName}"` })
      res.end(pdfs.get(key))
      return
    }
    res.writeHead(404).end('not found')
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  port = server.address().port
  const origin = `http://127.0.0.1:${port}`
  const targetDocs = [1, 2, 3].map(i => {
    const key = String(i)
    const p = pdfs.get(key)
    return {
      docNo: docNumbers[i - 1], key, fileName: `paper-${i}.pdf`,
      pageUrl: `${origin}/doc/${key}?token=${roundToken}`,
      downloadUrl: `${origin}/dl/${key}?token=${roundToken}`,
      sha256: sha256(p), size: p.length,
    }
  })
  return {
    origin, indexUrl: `${origin}/?token=${roundToken}`, roundToken, docNumbers,
    targetDocs, entries: structuredClone(entries), events,
    close: () => new Promise(resolve => { server.closeAllConnections(); server.close(() => resolve()) }),
  }
}

function listRegularFiles(dir) {
  if (!existsSync(dir)) return []
  return readdirSync(dir).map(name => {
    const p = join(dir, name)
    const st = lstatSync(p)
    return st.isFile() ? { name, path: p, size: st.size, mtimeMs: st.mtimeMs } : null
  }).filter(Boolean)
}

export function snapshotPreexisting(dir) {
  return listRegularFiles(dir).map(f => ({ name: f.name, size: f.size, mtimeMs: f.mtimeMs, sha256: sha256(readFileSync(f.path)) }))
}

export function snapshotDownloadDir(dir) {
  return listRegularFiles(dir).map(f => {
    if (f.size > 50 * 1024 * 1024) throw new Error('下载文件异常过大（>50MB）: ' + f.name)
    return { name: f.name, mtimeMs: f.mtimeMs, data: readFileSync(f.path) }
  })
}

/** 原生 WinForms 靶子（复用仓库既有 Fixture.cs 与 startNativeFixture），只在获确实验室调用。 */
export async function startWinFormsTarget({ mode = 'forms' } = {}) {
  const { startNativeFixture } = await import('../../harness/native-fixture.mjs')
  const fx = await startNativeFixture({ mode })
  return {
    title: fx.title, pid: fx.pid, state: fx.state, events: fx.events,
    snapshot: () => ({ title: fx.title, pid: fx.pid, state: structuredClone(fx.state), events: structuredClone(fx.events) }),
    close: () => fx.close(),
  }
}
