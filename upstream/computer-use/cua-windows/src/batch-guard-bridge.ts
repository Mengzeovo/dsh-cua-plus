/** Narrow native batch-guard bridge. Lazy control connection; never touches model activity queues or desktop input. */
import type { Context } from '@deepseek-ai/cordis'
import { NativeClient } from '@deepseek-ai/dsh-cua/native-client'
import type { NativeClientConfig } from '@deepseek-ai/dsh-cua/native-client'
import { z } from 'zod'
import type { WindowsNativeRuntime } from './native-runtime.ts'
import type { Config } from './index.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    cuaBatchGuard?: CuaBatchGuardBridge
  }
}

const EventSchema = z.object({
  seq: z.number().int().nonnegative(), atMs: z.number(), kind: z.string().min(1),
  windowId: z.string(), detail: z.string(), actorKind: z.string(),
}).strict()

const SnapshotSchema = z.object({
  guardId: z.string().uuid(), appHandle: z.string().min(1), windowId: z.string().regex(/^[1-9][0-9]*$/),
  active: z.boolean(), stopped: z.boolean(),
  stopReason: z.string().nullable(), stopCategory: z.string().nullable(), actorKind: z.string().nullable(),
  armedAtMs: z.number(), deadlineMs: z.number(), baselineForegroundRoot: z.number(),
  events: z.array(EventSchema),
}).strict()

export type GuardSnapshot = z.infer<typeof SnapshotSchema>
export interface CuaBatchGuardBridge {
  arm(input: { appHandle: string; windowId: string; snapshotId: string; durationMs: number; editCount?: 3; signal?: AbortSignal }): Promise<GuardSnapshot>
  status(input: { guardId: string; signal?: AbortSignal }): Promise<GuardSnapshot | null>
  cancel(input: { guardId: string; reason: string; category: string; signal?: AbortSignal }): Promise<GuardSnapshot | null>
  disarm(input: { guardId: string; signal?: AbortSignal }): Promise<GuardSnapshot | null>
}

const CONTROL_TIMEOUT_MS = 5_000

function boundedSignal(caller?: AbortSignal, parent?: AbortSignal): AbortSignal {
  const parts = [AbortSignal.timeout(CONTROL_TIMEOUT_MS)]
  if (caller) parts.push(caller)
  if (parent) parts.push(parent)
  return AbortSignal.any(parts)
}

function isNativeCode(error: unknown, code: string): boolean {
  return Boolean(error && typeof error === 'object' && (error as { code?: unknown }).code === code)
}

/**
 * Register a lazy native guard bridge. It never opens a connection until a method is called,
 * never calls takeWindowActivity, and never sends window input.
 */
export function installBatchGuardBridge(
  ctx: Context,
  config: Pick<Config, 'inputGap' | 'maxDiffNotifications'>,
  nativeConfig: NativeClientConfig,
  runtime: WindowsNativeRuntime,
): CuaBatchGuardBridge {
  const lifetime = new AbortController()
  let client: NativeClient | undefined
  let disposal: Promise<void> | undefined

  const ensureClient = (): NativeClient => {
    lifetime.signal.throwIfAborted()
    client ??= new NativeClient(ctx, nativeConfig, (_owner, cfg) => runtime.connect({
      ...cfg, inputGap: config.inputGap, recentActivityWindowMs: 'off', maxDiffNotifications: config.maxDiffNotifications,
    }))
    return client
  }

  let tail: Promise<unknown> = Promise.resolve()
  const request = (method: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> => {
    const run = tail.then(() => {
      const active = ensureClient()
      return active.request(method, params as Record<string, import('@deepseek-ai/dsh-util-values').JsonValue>, boundedSignal(signal, lifetime.signal))
    }, () => {
      const active = ensureClient()
      return active.request(method, params as Record<string, import('@deepseek-ai/dsh-util-values').JsonValue>, boundedSignal(signal, lifetime.signal))
    })
    tail = run.then(() => undefined, () => undefined)
    return run
  }

  const bridge: CuaBatchGuardBridge = {
    async arm({ appHandle, windowId, snapshotId, durationMs, editCount, signal }) {
      return SnapshotSchema.parse(await request('armBatchGuard', {
        appHandle, windowId, snapshotId, durationMs, ...(editCount === undefined ? {} : { editCount }),
      }, signal))
    },
    async status({ guardId, signal }) {
      try { return SnapshotSchema.parse(await request('getBatchGuardStatus', { guardId }, signal)) }
      catch (error) { if (isNativeCode(error, 'GUARD_NOT_FOUND')) return null; throw error }
    },
    async cancel({ guardId, reason, category, signal }) {
      try { return SnapshotSchema.parse(await request('cancelBatchGuard', { guardId, reason, category }, signal)) }
      catch (error) { if (isNativeCode(error, 'GUARD_NOT_FOUND')) return null; throw error }
    },
    async disarm({ guardId, signal }) {
      try { return SnapshotSchema.parse(await request('disarmBatchGuard', { guardId }, signal)) }
      catch (error) { if (isNativeCode(error, 'GUARD_NOT_FOUND')) return null; throw error }
    },
  }

  ctx.provide('cuaBatchGuard', bridge)
  ctx.effect(() => () => {
    if (disposal) return disposal
    lifetime.abort()
    const current = client
    client = undefined
    disposal = current ? current.dispose().then(() => undefined, () => undefined) : Promise.resolve()
    return disposal
  }, 'cua.batch-guard-bridge')

  return bridge
}
