import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

// One exclusive seal per lane. No migration of any uncertain or previously transmitted request.
export function reserveLane(directory, provider) {
  if (!['huoshan', 'kimi-coding'].includes(provider)) throw new Error('lane')
  const base = join(directory, provider)
  const read = ext => JSON.parse(readFileSync(base + ext, 'utf8'))
  if (existsSync(base + '.reserved')) {
    // One verified local-only rc.4 preflight stopped at fsync, before increment and before native fetch.
    const stop = read('.preflight.json')
    if (provider !== 'huoshan' || stop.provider !== provider || stop.marker?.at !== '2026-12-26T16:15:33.332Z' ||
        !isDeepStrictEqual(stop.marker, read('.reserved')) || stop.localStop !== 'FSYNC_UNAVAILABLE_BEFORE_NATIVE_FETCH' ||
        stop.requests !== 0 || stop.checks?.length !== 1 || stop.checks[0].sent !== 0 || stop.result?.requests !== 0) throw new Error('reserved')
  }
  const record = { provider, at: new Date().toISOString(), limit: 3 }
  // Node 24 disables fsync in permission mode. Do not grant broader rights: close and read back before dispatch.
  writeFileSync(base + '.dispatch', JSON.stringify(record), { flag: 'wx' })
  if (!isDeepStrictEqual(record, read('.dispatch'))) throw new Error('reservation')
}
