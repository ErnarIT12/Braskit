import type { Clock, Timers, Logger } from '@braskit/contracts'
import type { CoreStorage, OutboxRow } from './storage.ts'
import type { EffectCommand } from './types.ts'
import type { EventCore } from './engine.ts'
export type CancelToken = { readonly cancelled: boolean; onCancel(listener: () => void): void }
export type EffectHandler = {
  maxAttempts?: number
  run(
    payload: unknown,
    context: { effectId: number; attempt: number; cancel: CancelToken },
  ): Promise<EffectCommand[]>
  onFailed?(payload: unknown, error: string): EffectCommand[]
  onAbandoned?(payload: unknown): EffectCommand[]
}
export interface EffectWorker {
  start(): void
  wake(): void
  stop(graceMs?: number): Promise<void>
  idle(): Promise<void>
}
export function createEffectWorker(options: {
  core: EventCore
  storage: CoreStorage
  handlers: Record<string, EffectHandler>
  clock: Clock
  timers: Timers
  concurrency?: number
  backoff?: (attempt: number) => number
  logger?: Logger
}): EffectWorker {
  const { core, storage, clock, handlers, concurrency = 4 } = options
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) throw Error('Invalid concurrency')
  let started = false
  const active = new Map<number, () => void>(),
    waiters = new Set<() => void>()
  async function perform(row: OutboxRow) {
    const listeners = new Set<() => void>()
    const cancel = {
      cancelled: false,
      onCancel(listener: () => void) {
        if (cancel.cancelled) listener()
        else listeners.add(listener)
      },
    }
    active.set(row.id, () => {
      cancel.cancelled = true
      for (const listener of listeners) listener()
    })
    try {
      const handler = Object.hasOwn(handlers, row.type) ? handlers[row.type] : undefined
      if (!handler) {
        storage.failEffect(row.id, 'no_handler')
        return
      }
      const commands = await handler.run(row.payload, {
        effectId: row.id,
        attempt: row.attempts,
        cancel,
      })
      core.settleEffect({ effectId: row.id, outcome: 'done', commands })
    } catch (error) {
      storage.failEffect(row.id, String(error))
    } finally {
      active.delete(row.id)
      wake()
    }
  }
  function wake() {
    if (started && active.size < concurrency) {
      const rows = storage.claimEffects({ now: clock.now(), limit: concurrency - active.size })
      for (const row of rows) void Promise.resolve().then(() => perform(row))
      for (const row of rows) active.set(row.id, () => {})
    }
    if (!active.size) {
      for (const resolve of waiters) resolve()
      waiters.clear()
    }
  }
  function idle() {
    wake()
    return active.size ? new Promise<void>((resolve) => waiters.add(resolve)) : Promise.resolve()
  }
  return {
    start() {
      started = true
      wake()
    },
    wake,
    idle,
    stop() {
      started = false
      return idle()
    },
  }
}
