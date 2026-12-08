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
export function defaultBackoff(attempt: number) {
  return Math.min(60000, 1000 * 2 ** (attempt - 1))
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
  let generation = 0
  let stopping: Promise<void> | undefined
  let started = false
  let timer: { at: number; handle: unknown } | undefined
  function schedule(at: number | null) {
    if (timer?.at === at) return
    if (timer) options.timers.clearTimeout(timer.handle)
    timer = undefined
    if (at !== null)
      timer = {
        at,
        handle: options.timers.setTimeout(
          () => {
            timer = undefined
            wake()
          },
          Math.max(0, at - clock.now()),
        ),
      }
  }
  function settle(
    row: OutboxRow,
    outcome: 'done' | 'failed' | 'abandoned',
    commands: () => EffectCommand[],
    error?: string,
  ) {
    try {
      core.settleEffect({
        effectId: row.id,
        outcome,
        commands: commands(),
        ...(error === undefined ? {} : { error }),
      })
    } catch (cause) {
      options.logger?.error('Effect settlement failed', { effectId: row.id, cause })
      storage.transaction(() => storage.failEffect(row.id, 'settle_failed'))
    }
  }
  const active = new Map<number, () => void>(),
    waiters = new Set<() => void>()
  async function perform(row: OutboxRow) {
    const current = generation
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
      for (const listener of listeners) {
        try {
          listener()
        } catch (error) {
          options.logger?.error('Cancellation listener failed', { error })
        }
      }
    })
    try {
      await Promise.resolve()
      if (cancel.cancelled) return
      const handler = Object.hasOwn(handlers, row.type) ? handlers[row.type] : undefined
      if (!handler) {
        storage.failEffect(row.id, 'no_handler')
        return
      }
      try {
        const commands = await handler.run(row.payload, {
          effectId: row.id,
          attempt: row.attempts,
          cancel,
        })
        if (current !== generation) return
        settle(row, 'done', () => commands)
      } catch (cause) {
        if (current !== generation || cancel.cancelled) return
        const error = cause instanceof Error ? cause.message : String(cause)
        if (row.attempts >= (handler.maxAttempts ?? 5))
          settle(row, 'failed', () => handler.onFailed?.(row.payload, error) ?? [], error)
        else
          storage.retryEffect(row.id, {
            error,
            nextAttemptAt: clock.now() + (options.backoff ?? defaultBackoff)(row.attempts),
          })
      }
    } finally {
      if (current === generation) {
        active.delete(row.id)
        wake()
      }
    }
  }
  function wake() {
    if (started && active.size < concurrency) {
      const rows = storage.claimEffects({ now: clock.now(), limit: concurrency - active.size })
      for (const row of rows) void perform(row)
    }
    schedule(started && active.size < concurrency ? storage.nextEffectDueAt() : null)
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
      if (started || stopping) return
      for (const row of storage.listRunningEffects()) {
        const handler = Object.hasOwn(handlers, row.type) ? handlers[row.type] : undefined
        settle(row, 'abandoned', () => handler?.onAbandoned?.(row.payload) ?? [])
      }
      started = true
      wake()
    },
    wake,
    idle,
    stop(graceMs = 2000) {
      if (stopping) return stopping
      started = false
      schedule(null)
      for (const cancel of active.values()) cancel()
      if (!active.size) return Promise.resolve()
      let handle: unknown
      const timeout = new Promise<void>((resolve) => {
        handle = options.timers.setTimeout(resolve, graceMs)
      })
      stopping = Promise.race([idle(), timeout]).then(() => {
        options.timers.clearTimeout(handle)
        generation++
        active.clear()
        wake()
        stopping = undefined
      })
      return stopping
    },
  }
}
