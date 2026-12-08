import type { StorageRead, Timers } from '@braskit/contracts'

/** Keys follow ClientStorageKey from the contracts. */
export type ClientStorage = {
  get(key: string): Promise<StorageRead>
  set(key: string, value: unknown): Promise<void>
}

/**
 * Collects frequent changes into one write after they have stopped for delayMs. Writes run one at
 * a time, so an older value never lands after a newer one.
 */
export function createDebouncedWriter(
  storage: ClientStorage,
  key: string,
  options: { delayMs: number; timers: Timers; onError?(error: unknown): void },
): {
  schedule(value: unknown): void
  /** Resolves once everything scheduled so far has been written; rejects if its own write fails. */
  flush(): Promise<void>
} {
  let pending: { value: unknown } | undefined
  let timer: unknown
  let active = 0
  // Settles with the last queued write and never rejects.
  let tail = Promise.resolve()

  function write(value: unknown): Promise<void> {
    const start = async () => storage.set(key, value)
    // An idle writer calls storage.set right away: a closing page may run nothing later.
    const done = active === 0 ? start() : tail.then(start)
    active++
    const settled = () => {
      active--
    }
    tail = done.then(settled, settled)
    return done
  }
  function flush(): Promise<void> {
    if (!pending) return tail
    const { value } = pending
    pending = undefined
    options.timers.clearTimeout(timer)
    return write(value)
  }
  return {
    schedule(value) {
      options.timers.clearTimeout(timer)
      pending = { value }
      timer = options.timers.setTimeout(() => {
        flush().catch((error: unknown) => options.onError?.(error))
      }, options.delayMs)
    },
    flush,
  }
}
