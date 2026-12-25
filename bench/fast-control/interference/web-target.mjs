// 本机回环网页靶子：仅绑定 127.0.0.1 临时端口，不引用任何外网资源；回执只记哈希与长度。
import http from 'node:http'

const escapeHtml = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

function pageHtml(runTag, role, kind, marker) {
  const isA = role === 'A'
  return [
    '<!doctype html><html><head><meta charset="utf-8"><title>' + escapeHtml(marker) + '</title></head>',
    '<body>',
    '<h1>' + escapeHtml(marker) + '</h1>',
    '<p>角色 ' + role + ' 页面 ' + escapeHtml(kind) + '（无敏感内容，仅测试标记）</p>',
    '<input id="' + (isA ? 'textA' : 'textB') + '" name="' + (isA ? 'textA' : 'textB') + '" size="30">',
    '<button id="' + (isA ? 'buttonA' : 'submitB') + '">' + (isA ? 'A标记按钮' : 'B确认提交') + '</button>',
    '<div id="box" style="height:120px;overflow:auto;border:1px solid #888"><div style="height:900px">滚动区 ' + role + '</div></div>',
    '<script>',
    'const ROLE = ' + JSON.stringify(role) + ';',
    'let seq = 0;',
    'function send(extra) {',
    '  const body = Object.assign({ pageRole: ROLE, pageMarker: ' + JSON.stringify(marker) + ', clientSeq: ++seq, pageWall: Date.now(), pagePerf: performance.now() }, extra);',
    '  fetch("/receipt", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).catch(function(){});',
    '}',
    'document.addEventListener("mousedown", function(e){ send({ via: "MouseDown", field: (e.target && e.target.id) || "page" }); });',
    'document.addEventListener("wheel", function(){ send({ via: "Wheel", field: "scroll" }); }, { passive: true });',
    'document.addEventListener("keydown", function(){ send({ via: "KeyDown", field: "key" }); });',
    'document.addEventListener("click", function(e){ send({ via: "Click", field: (e.target && e.target.id) || "page" }); });',
    'document.addEventListener("input", function(e){',
    '  var v = e.target && typeof e.target.value === "string" ? e.target.value : "";',
    '  crypto.subtle.digest("SHA-256", new TextEncoder().encode(v)).then(function(buf){',
    '    var arr = Array.from(new Uint8Array(buf)).slice(0, 8).map(function(b){ return b.toString(16).padStart(2, "0") }).join("");',
    '    send({ via: "TextChanged", field: (e.target && e.target.id) || "field", valueHash: arr, valueLen: v.length });',
    '  });',
    '});',
    '</script>',
    '</body></html>',
  ].join('\n')
}

export function createWebTarget({ runTag = 'run' } = {}) {
  const receipts = []
  let seq = 0, server = null
  const routes = {
    '/win-a': ['A', 'win', 'D3W-' + runTag + '-A'],
    '/win-b': ['B', 'win', 'D3W-' + runTag + '-B'],
    '/tab-a': ['A', 'tab', 'D3W-' + runTag + '-A'],
    '/tab-b': ['B', 'tab', 'D3W-' + runTag + '-B'],
  }
  return {
    receipts,
    async listen(port = 0) {
      if (server) throw new Error('web target 已在监听')
      server = http.createServer((req, res) => {
        const path = (req.url || '/').split('?')[0]
        if (req.method === 'GET' && path === '/health') {
          res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}'); return
        }
        if (req.method === 'GET' && routes[path]) {
          const [role, kind, marker] = routes[path]
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
          res.end(pageHtml(runTag, role, kind, marker)); return
        }
        if (req.method === 'POST' && path === '/receipt') {
          let raw = ''
          req.setEncoding('utf8')
          req.on('data', chunk => { if (raw.length < 16384) raw += chunk })
          req.on('end', () => {
            try {
              const body = JSON.parse(raw)
              const clean = {
                seq: ++seq, observedAt: performance.timeOrigin + performance.now(),
                pageRole: String(body.pageRole ?? ''), windowRole: body.pageRole === 'A' ? 'A' : 'B',
                via: String(body.via ?? ''), field: String(body.field ?? ''),
                ...(typeof body.valueHash === 'string' && /^[0-9a-f]{16}$/.test(body.valueHash) ? { valueHash: body.valueHash } : {}),
                ...(Number.isInteger(body.valueLen) ? { valueLen: body.valueLen } : {}),
                ...(Number.isFinite(body.pageWall) ? { eventAt: body.pageWall } : {}),
                pagePerf: body.pagePerf,
              }
              receipts.push(clean)
              res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}')
            } catch { res.writeHead(400); res.end('bad json') }
          })
          return
        }
        res.writeHead(404); res.end('not found')
      })
      await new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(port, '127.0.0.1', resolve)
      })
      const actual = server.address().port
      return { port: actual, url: 'http://127.0.0.1:' + actual }
    },
    judgeReceipts(windowsMap = {}) {
      return receipts.map(r => ({
        ...r,
        windowRole: r.pageRole === 'A' ? 'A' : 'B',
        windowHwnd: windowsMap[r.windowRole]?.hwnd ?? null,
        hwnd: windowsMap[r.windowRole]?.hwnd ?? null,
      }))
    },
    async close() {
      if (!server) return
      const s = server; server = null
      s.closeAllConnections?.()
      await new Promise(resolve => s.close(() => resolve()))
    },
  }
}
