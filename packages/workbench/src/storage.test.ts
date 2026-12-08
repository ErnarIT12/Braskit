import type { Timers } from '@braskit/contracts'
import { afterEach, expect, test, vi } from 'vitest'
import { createDebouncedWriter, type ClientStorage } from './storage.ts'

// Only what the tests need: the package is built without the Node types.
type RejectionListener = (reason: unknown) => void
declare const process: {
  on(event: 'unhandledRejection', listener: RejectionListener): void
  off(event: 'unhandledRejection', listener: RejectionListener): void
}

const timerQueues: Array<Map<number, unknown>> = []
afterEach(() => {
  for (const queue of timerQueues.splice(0)) expect(queue.size).toBe(0)
})

function fakeTimers() {
  let now = 0
  const pending = new Map<number, { at: number; callback: () => void }>()
  let nextHandle = 0
  timerQueues.push(pending)
  const timers: Timers = {
    setTimeout(callback, ms) {
      pending.set(++nextHandle, { at: now + ms, callback })
      return nextHandle
    },
    clearTimeout(handle) {
      pending.delete(handle as number)
    },
  }
  function advance(ms: number) {
    now += ms
    for (const [handle, timer] of pending) {
      if (timer.at > now) continue
      pending.delete(handle)
      timer.callback()
    }
  }
  return { timers, advance }
}

function setup(set: ClientStorage['set'] = async () => {}) {
  const storage = { get: vi.fn<ClientStorage['get']>(), set: vi.fn(set) }
  const { timers, advance } = fakeTimers()
  const onError = vi.fn()
  const writer = createDebouncedWriter(storage, 'layout.main', { delayMs: 300, timers, onError })
  return { storage, writer, advance, onError }
}

test('writes only the last value once the delay has passed without changes', () => {
  const { storage, writer, advance } = setup()

  writer.schedule(1)
  advance(200)
  writer.schedule(2)
  writer.schedule(3)
  advance(299)
  expect(storage.set).not.toHaveBeenCalled()

  advance(1)
  expect(storage.set.mock.calls).toEqual([['layout.main', 3]])
})

test('flush writes the pending value at once and only once', async () => {
  const { storage, writer, advance } = setup()

  writer.schedule('value')
  const flushed = writer.flush()
  // The write starts before flush returns, so it can still happen while a page unloads.
  expect(storage.set.mock.calls).toEqual([['layout.main', 'value']])
  await flushed

  advance(300)
  expect(storage.set).toHaveBeenCalledTimes(1)
})

test('flush writes nothing when nothing is pending', async () => {
  const { storage, writer, advance } = setup()

  await writer.flush()
  writer.schedule(1)
  advance(300)
  await writer.flush()

  expect(storage.set).toHaveBeenCalledTimes(1)
})

test('reports a failed delayed write', async () => {
  const failure = new Error('disk full')
  const { writer, advance, onError } = setup(() => Promise.reject(failure))

  writer.schedule(1)
  advance(300)

  await vi.waitFor(() => expect(onError).toHaveBeenCalledWith(failure))
})

test('rejects flush when its write fails', async () => {
  const failure = new Error('disk full')
  const { writer, onError } = setup(() => {
    throw failure
  })

  writer.schedule(1)

  await expect(writer.flush()).rejects.toBe(failure)
  expect(onError).not.toHaveBeenCalled()
})

/** Lets every promise reaction run, and Node report any rejection that nothing handled. */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

/** A storage whose writes finish only when the test says so. */
function manualSetup() {
  const writes: Array<{ value: unknown; succeed(): void; fail(error: Error): void }> = []
  let stored: unknown
  const harness = setup(
    (_key, value) =>
      new Promise<void>((resolve, reject) => {
        const succeed = () => {
          stored = value
          resolve()
        }
        writes.push({ value, succeed, fail: reject })
      }),
  )
  return {
    ...harness,
    writes,
    started: () => writes.map((write) => write.value),
    stored: () => stored,
  }
}

/** Reports whether a promise has settled without waiting for it. */
function watch(promise: Promise<void>) {
  const state = { done: false }
  const done = () => {
    state.done = true
  }
  void promise.then(done, done)
  return state
}

test('flush waits its turn behind a delayed write that is still running', async () => {
  const { writer, advance, writes, started, stored } = manualSetup()

  writer.schedule('a')
  advance(300)
  writer.schedule('b')
  const flushed = writer.flush()
  const state = watch(flushed)
  await settle()
  expect(started()).toEqual(['a'])

  writes[0]?.succeed()
  await settle()
  expect(started()).toEqual(['a', 'b'])
  expect(state.done).toBe(false)

  writes[1]?.succeed()
  await flushed
  expect(stored()).toBe('b')
})

test('flush with nothing pending waits for the write that is running', async () => {
  const { writer, advance, writes } = manualSetup()

  writer.schedule('a')
  advance(300)
  const flushed = writer.flush()
  const state = watch(flushed)
  await settle()
  expect(state.done).toBe(false)

  writes[0]?.succeed()
  await flushed
})

test('delayed writes run one at a time and in order', async () => {
  const { writer, advance, writes, started, stored } = manualSetup()

  writer.schedule('a')
  advance(300)
  writer.schedule('b')
  advance(300)
  await settle()
  expect(started()).toEqual(['a'])

  writes[0]?.succeed()
  await settle()
  writes[1]?.succeed()
  await settle()
  expect(started()).toEqual(['a', 'b'])
  expect(stored()).toBe('b')
})

test('a failed write does not block the next one', async () => {
  const { writer, advance, writes, started, stored } = manualSetup()

  writer.schedule('a')
  advance(300)
  writer.schedule('b')
  const flushed = writer.flush()
  writes[0]?.fail(new Error('disk full'))
  await settle()
  expect(started()).toEqual(['a', 'b'])

  writes[1]?.succeed()
  await flushed
  expect(stored()).toBe('b')
})

test('flush rejects with the error of its own queued write only', async () => {
  const { writer, advance, writes, onError } = manualSetup()
  const first = new Error('first')
  const second = new Error('second')

  writer.schedule('a')
  advance(300)
  writer.schedule('b')
  const own = expect(writer.flush()).rejects.toBe(second)
  writes[0]?.fail(first)
  await settle()
  writes[1]?.fail(second)

  await own
  expect(onError.mock.calls).toEqual([[first]])
})

test('failed writes never leave a rejection unhandled', async () => {
  const unhandled = vi.fn()
  process.on('unhandledRejection', unhandled)
  try {
    const { writer, advance, writes, onError } = manualSetup()
    const failure = new Error('disk full')

    writer.schedule('a')
    advance(300)
    writer.schedule('b')
    advance(300)
    const waiting = writer.flush()
    writes[0]?.fail(failure)
    await settle()
    writes[1]?.fail(failure)
    await waiting
    await settle()

    expect(onError.mock.calls).toEqual([[failure], [failure]])
    expect(unhandled).not.toHaveBeenCalled()
  } finally {
    process.off('unhandledRejection', unhandled)
  }
})

test('starts a write at once when none is running', async () => {
  const { writer, advance, writes, started } = manualSetup()

  writer.schedule('a')
  advance(300)
  expect(started()).toEqual(['a'])
  writes[0]?.succeed()
  await settle()

  writer.schedule('b')
  const flushed = writer.flush()
  expect(started()).toEqual(['a', 'b'])
  writes[1]?.succeed()
  await flushed
})
