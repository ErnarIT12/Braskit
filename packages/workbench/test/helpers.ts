// Stand-ins and probes shared by the workbench tests.
import type { StorageRead } from '@braskit/contracts'
import { vi } from 'vitest'

/** A ClientStorage that keeps values in memory and records the order of writes. */
export function createMemoryStorage(initial: Record<string, StorageRead> = {}) {
  const values = new Map<string, StorageRead>(Object.entries(initial))
  const storage = {
    writes: [] as Array<[string, unknown]>,
    /** Keys whose writes reject. */
    failing: new Set<string>(),
    /** Keys whose reads reject. */
    unreadable: new Set<string>(),
    get(key: string): Promise<StorageRead> {
      if (storage.unreadable.has(key)) return Promise.reject(new Error('unreadable'))
      return Promise.resolve(values.get(key) ?? { kind: 'missing' })
    },
    set(key: string, value: unknown): Promise<void> {
      if (storage.failing.has(key)) return Promise.reject(new Error('disk full'))
      storage.writes.push([key, value])
      values.set(key, { kind: 'value', value })
      return Promise.resolve()
    },
    /** What is stored under the key, or undefined. */
    read(key: string): unknown {
      const stored = values.get(key)
      return stored?.kind === 'value' ? stored.value : undefined
    },
    keysWritten: () => storage.writes.map(([key]) => key),
  }
  return storage
}

/**
 * Fake timers that Testing Library recognises: it only advances them for its own waits when a
 * global named `jest` says so.
 */
export function useFakeTimersForUi(): () => void {
  vi.useFakeTimers()
  vi.stubGlobal('jest', { advanceTimersByTime: (ms: number) => vi.advanceTimersByTime(ms) })
  return () => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  }
}

/** Counts the listeners of the given types that are still attached to the targets. */
export function trackListeners(targets: EventTarget[], types: readonly string[]) {
  let active = 0
  const spies = targets.flatMap((target) => {
    // The target's own methods: jsdom's window is not an instance of Node's EventTarget.
    const add = target.addEventListener.bind(target)
    const remove = target.removeEventListener.bind(target)
    return [
      vi.spyOn(target, 'addEventListener').mockImplementation((type, listener, options) => {
        if (types.includes(type)) active++
        add(type, listener, options)
      }),
      vi.spyOn(target, 'removeEventListener').mockImplementation((type, listener, options) => {
        if (types.includes(type)) active--
        remove(type, listener, options)
      }),
    ]
  })
  return { active: () => active, restore: () => spies.forEach((spy) => spy.mockRestore()) }
}
