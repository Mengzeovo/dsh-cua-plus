// 最小 MCP stdio 客户端：启动 dsh --profile cua-mcp，调用 cua_run_code，并按白名单应答应用授权。
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { dshCli, dshExe, dshHome } from './paths.mjs'

/**
 * 用 DSH_CUA_PATCH 换后端时，补丁里按包名引用的插件必须先装进这个 home 的 cua-mcp 配置，
 * 否则 DSH 不给它解析 @deepseek-ai/* 依赖。插件目录取 DSH_CUA_PLUS_DIR，默认是补丁文件上两级（<仓库>/dev/xxx.patch.yml）。
 */
function ensurePlusInstalled(home) {
  const patch = process.env.DSH_CUA_PATCH
  if (!patch) return
  const plusDir = process.env.DSH_CUA_PLUS_DIR ?? dirname(dirname(patch))
  const manifest = join(home, 'profiles', 'cua-mcp', 'package.json')
  const name = JSON.parse(readFileSync(join(plusDir, 'package.json'), 'utf8')).name
  if (existsSync(manifest) && JSON.parse(readFileSync(manifest, 'utf8')).dependencies?.[name]) return
  const r = spawnSync(dshExe, ['--expose-internals', dshCli, 'plugin', '--profile', 'cua-mcp', 'add', `link:${plusDir.replace(/\\/g, '/')}`], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', DSH_HOME: home }, encoding: 'utf8', timeout: 300_000, windowsHide: true,
  })
  if (r.status !== 0) throw new Error(`把 ${name} 装进 ${home} 失败：${r.stdout}\n${r.stderr}`)
}

/**
 * 连接 cua-mcp。
 * @param {{ allowApps?: RegExp[], consent?: 'elicit'|'allow', startupTimeoutMs?: number, home?: string }} options
 *   home：这个连接用的 Harness home，默认 paths.dshHome；并行用例用它区分“共用 home”和“各用各的 home”。
 *   allowApps：授权请求的文字匹配其中任一项才放行（本次会话），其余一律拒绝。
 */
export async function connectCua({ allowApps = [], consent = 'elicit', startupTimeoutMs = 180_000, home = dshHome } = {}) {
  mkdirSync(home, { recursive: true })
  ensurePlusInstalled(home)
  // DSH_CUA_PATCH：额外的补丁层（例如 dsh-cua-plus/dev/cua-mcp.patch.yml），用来换成被测的 Windows 后端。
  const patch = process.env.DSH_CUA_PATCH ? ['--patch', process.env.DSH_CUA_PATCH] : []
  const child = spawn(dshExe, ['--expose-internals', dshCli, '--profile', 'cua-mcp', ...patch], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', DSH_HOME: home, DSH_CUA_CONSENT: consent },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  })
  let stderr = ''
  child.stderr.setEncoding('utf8').on('data', d => { stderr = (stderr + d).slice(-200_000) })
  const exited = once(child, 'exit')
  const pending = new Map()
  const elicitations = []
  let seq = 0
  const send = msg => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n')

  function answer(params) {
    const text = JSON.stringify(params)
    const allowed = allowApps.some(re => re.test(text))
    const [field, schema] = Object.entries(params?.requestedSchema?.properties ?? {})[0] ?? []
    const options = schema?.enum ?? schema?.oneOf?.map(o => o.const) ?? []
    const choice = allowed ? (options.find(o => /session/i.test(o)) ?? options.find(o => /^allow/i.test(o))) : undefined
    const result = field && choice ? { action: 'accept', content: { [field]: choice } } : { action: 'decline' }
    elicitations.push({ params, result })
    return result
  }

  createInterface({ input: child.stdout }).on('line', line => {
    let msg
    try { msg = JSON.parse(line) } catch { return }
    if (msg.method && msg.id !== undefined) {
      if (msg.method === 'elicitation/create') return send({ id: msg.id, result: answer(msg.params) })
      if (msg.method === 'ping') return send({ id: msg.id, result: {} })
      return send({ id: msg.id, error: { code: -32601, message: `unsupported: ${msg.method}` } })
    }
    const waiter = msg.id !== undefined && pending.get(msg.id)
    if (!waiter) return
    pending.delete(msg.id)
    if (msg.error) waiter.reject(new Error(`${msg.error.message}`))
    else waiter.resolve(msg.result)
  })

  function request(method, params, timeoutMs) {
    const id = ++seq
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${method} 超时（${timeoutMs} ms）\n${stderr.slice(-2000)}`)) }, timeoutMs)
      pending.set(id, { retire: () => clearTimeout(timer), resolve: v => { clearTimeout(timer); resolve(v) }, reject: e => { clearTimeout(timer); reject(e) } })
      send({ id, method, params })
    })
  }

  exited.then(([code]) => { for (const w of pending.values()) w.reject(new Error(`cua-mcp 已退出（${code}）\n${stderr.slice(-2000)}`)) })
  await request('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: { elicitation: {} },
    clientInfo: { name: 'dsh-cua', version: '0.1.0' },
  }, startupTimeoutMs)
  send({ method: 'notifications/initialized' })

  return {
    elicitations,
    stderr: () => stderr,
    /**
     * 运行一段 cua 程序。程序里用 inspect() 输出的文字会拼起来返回。
     * @returns {Promise<{ text: string, content: any[], ms: number }>}
     */
    async run(code, description, timeoutMs = 120_000) {
      const started = performance.now()
      const result = await request('tools/call', { name: 'cua_run_code', arguments: { code, description, timeoutMs } }, timeoutMs + 30_000)
      const ms = performance.now() - started
      const text = (result?.content ?? []).filter(c => c.type === 'text').map(c => c.text).join('\n')
      if (result?.isError) throw new Error(`cua_run_code 失败：${text}`)
      return { text, content: result?.content ?? [], ms }
    },
    async reset() {
      const result = await request('tools/call', { name: 'cua_reset', arguments: {} }, 90_000)
      const text = result.content.map(c => c.text).join('\n')
      if (result.isError) throw new Error(text)
      return text
    },
    // The MCP server need not reply to a cancelled request. The caller must independently
    // observe a release and a subsequent successful serialized program on this connection.
    async cancelDuringRun(code, description, observed) {
      const started = Date.now()
      const call = request('tools/call', { name: 'cua_run_code', arguments: { code, description, timeoutMs: 60_000 } }, 90_000)
      const requestId = seq
      // Do not interpret an early program failure as cancellation.
      const early = call.then(() => { throw new Error('Program finished before cancellation') })
      await Promise.race([early, observed()])
      const waiter = pending.get(requestId)
      if (!waiter) throw new Error('No in-flight program to cancel')
      const sent = Date.now()
      send({ method: 'notifications/cancelled', params: { requestId, reason: 'rc4_mixed_cancel' } })
      pending.delete(requestId)
      waiter.retire() // retire the local timer only; no server receipt is inferred
      return { requestId, started, sent }
    },
    async close() {
      const started = Date.now()
      child.stdin.end()
      await Promise.race([exited, delay(3_000)])
      const forced = child.exitCode === null
      if (forced) { child.kill(); await Promise.race([exited, delay(3_000)]) }
      return { pid: child.pid, started, finished: Date.now(), forced, code: child.exitCode }
    },
  }
}