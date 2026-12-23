// 测试专用：把一个 C# 线探针进程的多路 JSONL 流拆分成多个独立 NativeChannel 供真实 NativeClient 使用。
import { spawn } from 'node:child_process'
import { PassThrough, Writable } from 'node:stream'

export function createProbeRouter({ dllPath, dotnetExe, env = {} }) {
  const child = spawn(dotnetExe, [dllPath, '--batch-guard-probe'], {
    stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    env: { ...process.env, ...env },
  })
  let stderr = ''
  child.stderr.on('data', d => { stderr = (stderr + d.toString('utf8')).slice(-4000) })
  child.stdout.setEncoding('utf8')
  const channels = new Map()
  let buf = ''
  let closed = false
  let exitResolve
  const exitPromise = new Promise(resolve => { exitResolve = resolve })
  const onExit = (code, signal) => {
    if (closed) return
    closed = true
    for (const entry of channels.values()) {
      if (!entry.closed) { entry.closed = true; try { entry.stdout.push(null) } catch {} entry.closeResolve() }
    }
    exitResolve({ code, signal })
  }
  child.once('exit', onExit)
  child.once('error', err => { stderr += ' router child error: ' + String(err?.message ?? err); onExit(null, null) })

  function deliver(connKey, payload) {
    const entry = channels.get(connKey)
    if (entry && !entry.closed) entry.stdout.write(JSON.stringify(payload) + '\n')
  }
  child.stdout.on('data', chunk => {
    buf += chunk
    let idx
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim()
      buf = buf.slice(idx + 1)
      if (!line) continue
      try {
        const obj = JSON.parse(line)
        deliver(obj.conn, obj.payload)
      } catch (e) { stderr += ' router parse error: ' + String(e && e.message) }
    }
  })

  function openChannel(connKey) {
    if (closed) throw new Error('probe router child already exited')
    const existing = channels.get(connKey)
    if (existing && !existing.closed) throw new Error('duplicate logical connection key: ' + connKey)
    if (existing && existing.closed) channels.delete(connKey)
    const stdout = new PassThrough()
    let pending = ''
    const entry = {
      stdin: null, stdout, closed: false, closeResolve: null,
      done: exitPromise.then(() => undefined),
      close() {
        if (entry.closed) return
        entry.closed = true
        if (!closed) {
          try { if (child.stdin.writable) child.stdin.write(JSON.stringify({ conn: connKey, payload: { type: 'close' } }) + '\n') } catch {}
        }
        if (channels.get(connKey) === entry) channels.delete(connKey)
        try { stdout.push(null) } catch {}
        entry.closeResolve()
      },
      async waitForClose() { await closedPromise },
    }
    let closeResolve
    const closedPromise = new Promise(r => { closeResolve = r })
    entry.closeResolve = closeResolve
    const stdin = new Writable({
      write(chunk, _enc, cb) {
        if (entry.closed) { cb(); return }
        if (closed || !child.stdin.writable) { cb(new Error('probe router child stdin closed')); return }
        pending += chunk.toString('utf8')
        let i
        while ((i = pending.indexOf('\n')) >= 0) {
          const line = pending.slice(0, i).trim()
          pending = pending.slice(i + 1)
          if (line) {
            try {
              const frame = JSON.parse(line)
              child.stdin.write(JSON.stringify({ conn: connKey, payload: frame }) + '\n')
            } catch (e) { cb(e); return }
          }
        }
        cb()
      },
      final(cb) { cb() }, // 共享探针进程的 stdin 绝不在单连接关闭时结束
    })
    entry.stdin = stdin
    channels.set(connKey, entry)
    return entry
  }

  return {
    child,
    openChannel,
    closeChannel(key) { channels.get(key)?.close(); channels.delete(key) },
    channelCount: () => channels.size,
    async dispose() {
      for (const e of [...channels.values()]) { if (!e.closed) e.close() }
      if (!closed) {
        try { child.stdin.end() } catch {}
        const timer = setTimeout(() => { try { child.kill() } catch {} }, 3000)
        await exitPromise
        clearTimeout(timer)
      }
    },
    stderrTail: () => stderr,
  }
}
