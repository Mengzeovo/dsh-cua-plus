// Minimal newline-delimited JSON-RPC MCP client for controlling the host child over stdio.
// Never sends tools/call; only initialize, notifications/initialized, and server-request replies.
import { createInterface } from 'node:readline'

export function createMcpStdioClient({ child, onElicit, clientInfo = { name: 'card031-lab', version: '1.0.0' } }) {
  const pending = new Map()
  const stats = { requestsFromServer: [], invalidLines: 0, notificationsFromServer: 0 }
  let seq = 0, closed = false
  function send(msg) {
    if (closed || !child.stdin || child.stdin.destroyed || child.stdin.writable === false) return false
    try { child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n'); return true } catch { return false }
  }
  function onMessage(msg) {
    if (!msg || typeof msg !== 'object') { stats.invalidLines++; return }
    if (typeof msg.method === 'string') {
      if (msg.id !== undefined) {
        stats.requestsFromServer.push({ method: msg.method, id: msg.id })
        if (msg.method === 'ping') return void send({ id: msg.id, result: {} })
        if (msg.method === 'elicitation/create') {
          Promise.resolve().then(() => onElicit(msg.params))
            .then(result => send({ id: msg.id, result }))
            .catch(() => send({ id: msg.id, result: { action: 'decline' } }))
          return
        }
        return void send({ id: msg.id, error: { code: -32601, message: 'unsupported by card031 lab client' } })
      }
      stats.notificationsFromServer++
      return
    }
    if (msg.id !== undefined && pending.has(msg.id)) {
      const p = pending.get(msg.id)
      pending.delete(msg.id)
      clearTimeout(p.timer)
      if (msg.error) p.reject(new Error('MCP error: ' + (msg.error.message || 'unknown')))
      else p.resolve(msg.result)
    }
  }
  const rl = createInterface({ input: child.stdout, crlfDelay: Infinity })
  rl.on('line', line => {
    if (!line || !line.trim()) return
    let msg
    try { msg = JSON.parse(line) } catch { stats.invalidLines++; return }
    try { onMessage(msg) } catch { stats.invalidLines++ }
  })
  function request(method, params, timeoutMs) {
    return new Promise((resolve, reject) => {
      const id = ++seq
      const timer = setTimeout(() => {
        if (pending.delete(id)) reject(new Error('MCP ' + method + ' timeout after ' + timeoutMs + 'ms'))
      }, timeoutMs)
      timer.unref?.()
      pending.set(id, { resolve, reject, timer })
      if (!send({ id, method, params })) {
        pending.delete(id); clearTimeout(timer); reject(new Error('MCP stdin not writable'))
      }
    })
  }
  return {
    stats,
    initialize({ timeoutMs = 30000 } = {}) {
      return request('initialize', {
        protocolVersion: '2025-06-18',
        capabilities: { elicitation: { form: {} } },
        clientInfo,
      }, timeoutMs).then(result => { send({ method: 'notifications/initialized' }); return result })
    },
    close() {
      if (closed) return
      closed = true
      rl.close()
      for (const p of pending.values()) { clearTimeout(p.timer); p.reject(new Error('MCP client closed')) }
      pending.clear()
      // Intentionally do NOT end child.stdin here: owner controls child.stdin lifetime.
    },
  }
}
