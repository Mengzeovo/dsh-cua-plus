// 网页表单靶子：本地 HTTP 服务提供表单页，并记录页面上报的每个字段值，作为判断对错的真值。
import http from 'node:http'
import { randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

function formHtml(title, fields) {
  const rows = Array.from({ length: fields }, (_, i) =>
    `<p><label for="field-${i + 1}">字段 ${i + 1}</label> <input id="field-${i + 1}" name="field-${i + 1}" autocomplete="off"></p>`).join('\n')
  // 同时监听 input/change 事件并定时轮询 DOM：既能拿到最终值，也能看出值是否伴随了真实的输入事件。
  const script = `
const seen = {};
function report(el, via) {
  seen[el.id] = el.value;
  fetch('/event', { method: 'POST', headers: { 'content-type': 'application/json' }, keepalive: true,
    body: JSON.stringify({ field: el.id, value: el.value, via, t: performance.now() }) });
}
for (const el of document.querySelectorAll('input')) {
  el.addEventListener('input', () => report(el, 'input'));
  el.addEventListener('change', () => report(el, 'change'));
}
setInterval(() => { for (const el of document.querySelectorAll('input')) if ((seen[el.id] ?? '') !== el.value) report(el, 'poll'); }, 100);
`
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${title}</title></head>` +
    `<body><h1>${title}</h1><form onsubmit="return false">${rows}</form><script>${script}</script></body></html>`
}

/**
 * 启动表单靶子。
 * @param {{ fields?: number }} options 字段数量
 */
export async function startFormFixture({ fields = 50 } = {}) {
  const title = `dsh-cua form ${fields} ${randomBytes(3).toString('hex')}`
  const state = {}
  const events = []
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/form') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      return res.end(formHtml(title, fields))
    }
    if (req.method === 'POST' && req.url === '/event') {
      let body = ''
      req.setEncoding('utf8').on('data', d => { body += d }).on('end', () => {
        try {
          const e = JSON.parse(body)
          state[e.field] = e.value
          events.push({ ...e, at: Date.now() })
        } catch {}
        res.writeHead(204).end()
      })
      return
    }
    res.writeHead(404).end()
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  return {
    url: `http://127.0.0.1:${port}/form`,
    title,
    state,
    events,
    /** 等某个字段变成期望值；超时返回当时的值。 */
    async waitFor(field, value, timeoutMs = 5000) {
      const until = Date.now() + timeoutMs
      while (state[field] !== value && Date.now() < until) await delay(25)
      return state[field]
    },
    close: () => new Promise(resolve => { server.closeAllConnections(); server.close(() => resolve()) }),
  }
}
