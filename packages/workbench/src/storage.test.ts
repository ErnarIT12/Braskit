import type { Timers } from '@braskit/contracts'
import { expect, test, vi } from 'vitest'
import { createDebouncedWriter, type ClientStorage } from './storage.ts'

function fakeTimers() {
  let now = 0
  const pending = new Map<number, { at: number; callback: () => void }>()
  let nextHandle = 0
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
