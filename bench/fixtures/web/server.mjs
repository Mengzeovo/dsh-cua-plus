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

const reporter = `
function send(field, value, via) {
  fetch('/event', { method: 'POST', headers: { 'content-type': 'application/json' }, keepalive: true,
    body: JSON.stringify({ field, value, via, t: performance.now() }) });
}
`

function listHtml(title, items) {
  const rows = Array.from({ length: items }, (_, i) => `<li><button id="item-${i + 1}">条目 ${i + 1}</button></li>`).join('')
  const script = reporter + `
document.addEventListener('click', e => {
  const b = e.target.closest('button[id^="item-"]');
  if (b) send('pressed', b.id, 'click');
});
`
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${title}</title></head>` +
    `<body><h1>${title}</h1><ul>${rows}</ul><script>${script}</script></body></html>`
}

function dynamicHtml(title, delayMs) {
  const script = reporter + `
let round = 0;
const slot = document.getElementById('slot');
document.getElementById('start').addEventListener('click', () => {
  const r = ++round;
  slot.replaceChildren();
  setTimeout(() => {
    const b = document.createElement('button');
    b.id = 'confirm-' + r;
    b.textContent = '确认';
    b.addEventListener('click', () => send('clicked-' + r, String(performance.now()), 'click'));
    slot.append(b);
    send('shown-' + r, String(performance.now()), 'timer');
  }, ${delayMs});
});
`
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${title}</title></head>` +
    `<body><h1>${title}</h1><button id="start">开始</button><div id="slot"></div><script>${script}</script></body></html>`
}

function controlsHtml(title) {
  const script = reporter + `
let clicks = 0;
const t = document.getElementById('text1');
t.addEventListener('input', () => send('text1', t.value, 'input'));
document.getElementById('button1').addEventListener('click', () => send('button1', String(++clicks), 'click'));
const c = document.getElementById('check1');
c.addEventListener('change', () => send('check1', String(c.checked), 'change'));
const s = document.getElementById('combo1');
s.addEventListener('change', () => send('combo1', s.value, 'change'));
let last = '';
setInterval(() => { if (t.value !== last) { last = t.value; send('text1', t.value, 'poll'); } }, 100);
`
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${title}</title></head><body><h1>${title}</h1>` +
    '<p><input id="text1" aria-label="文本 1" autocomplete="off"></p>' +
    '<p><button id="button1">确定</button></p>' +
    '<p><label><input type="checkbox" id="check1"> 选项</label></p>' +
    '<p><select id="combo1" aria-label="下拉 1"><option value="甲">甲</option><option value="乙">乙</option><option value="丙">丙</option></select></p>' +
    `<script>${script}</script></body></html>`
}

/**
 * 起一个本地页面服务：GET 页面，POST /event 记录页面上报的 { field, value, via, t }。
 * state 保存每个 field 的最新值，events 保存全部上报，作为判断对错的真值。
 */
async function servePage(path, title, html) {
  const state = {}
  const events = []
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === path) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      return res.end(html)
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
    url: `http://127.0.0.1:${port}${path}`,
    title,
    state,
    events,
    /** 等某个字段出现（任意值）；超时返回 undefined。 */
    async waitForField(field, timeoutMs = 5000) {
      const until = Date.now() + timeoutMs
      while (state[field] === undefined && Date.now() < until) await delay(25)
      return state[field]
    },
    /** 等某个字段变成期望值；超时返回当时的值。 */
    async waitFor(field, value, timeoutMs = 5000) {
      const until = Date.now() + timeoutMs
      while (state[field] !== value && Date.now() < until) await delay(25)
      return state[field]
    },
    close: () => new Promise(resolve => { server.closeAllConnections(); server.close(() => resolve()) }),
  }
}

const suffix = () => randomBytes(3).toString('hex')

/** 表单靶子：fields 个输入框，id 为 field-1…，标签为“字段 1”…。 */
export async function startFormFixture({ fields = 50 } = {}) {
  const title = `dsh-cua form ${fields} ${suffix()}`
  return servePage('/form', title, formHtml(title, fields))
}

/** 动态按钮靶子：每次按下“开始”（id=start），延迟 delayMs 后插入“确认”（id=confirm-轮次，每轮不同，避免把上一轮的旧按钮当成新的）；上报 shown-轮次、clicked-轮次（页面时钟毫秒）。 */
export async function startDynamicFixture({ delayMs = 1000 } = {}) {
  const title = `dsh-cua dynamic ${delayMs} ${suffix()}`
  return servePage('/dynamic', title, dynamicHtml(title, delayMs))
}

/** 控件靶子：文本框 text1、按钮 button1、复选框 check1、下拉框 combo1，和原生靶子是同一组控件。 */
export async function startControlsFixture() {
  const title = `dsh-cua controls ${suffix()}`
  return servePage('/controls', title, controlsHtml(title))
}

/** 长列表靶子：items 个按钮，id 为 item-1…；按下时上报 field=pressed。 */
export async function startListFixture({ items = 1000 } = {}) {
  const title = `dsh-cua list ${items} ${suffix()}`
  return servePage('/list', title, listHtml(title, items))
}