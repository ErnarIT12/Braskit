import { test, expect, vi } from 'vitest'
import { z } from 'zod'
import { command, type EffectCommand } from './types.ts'
import { createEventCore } from './engine.ts'
import { createMemoryStorage } from './memory-storage.ts'
import { createEffectWorker, defaultBackoff, type EffectHandler } from './effects.ts'
function setup(handler: EffectHandler, concurrency = 4) {
  const storage = createMemoryStorage(),
    logger = { warn: vi.fn(), error: vi.fn() }
  let now = 100
  const clock = { now: () => now }
  const callbacks = new Map<unknown, { fn: () => void; at: number }>()
  const timers = {
    setTimeout(fn: () => void, ms: number) {
      callbacks.set(fn, { fn, at: now + ms })
      return fn
    },
    clearTimeout(id: unknown) {
      callbacks.delete(id)
    },
  }
  const core = createEventCore({
    clock,
    storage,
    logger,
    newId: () => '',
    modules: [
      {
        name: 'counter',
        commands: {
          finish: command(z.string(), (data, ctx) => {
            if (data === 'throw') throw Error('failed decision')
            return {
              kind: 'accept',
              events: [{ stream: 'one', type: 'finished', data }],
              result: ctx.actor,
            }
          }),
        },
        events: { finished: { version: 1, data: z.string() } },
        project: () => [],
      },
    ],
  })
  const worker = createEffectWorker({
    core,
    storage,
    clock,
    timers,
    handlers: { work: handler },
    concurrency,
    logger,
  })
  function enqueue(lane: string, type = 'work') {
    storage.enqueueEffects([{ lane, type, payload: lane }], { now })
  }
  function advance(ms: number) {
    now += ms
    for (const [key, timer] of Array.from(callbacks))
      if (timer.at <= now) {
        callbacks.delete(key)
        timer.fn()
      }
  }
  return { worker, storage, core, enqueue, advance, callbacks, logger }
}
test.each([1, 2])('claims lanes within concurrency %i', async (concurrency) => {
  const releases: Array<() => void> = []
  const run = vi.fn(
    (payload: unknown) =>
      new Promise<EffectCommand[]>((resolve) =>
        releases.push(() =>
          resolve([
            { type: 'finish', payload },
            { type: 'finish', payload },
          ]),
        ),
      ),
  )
  const { core, worker, enqueue, storage } = setup({ run }, concurrency)
  const listener = vi.fn()
  core.onCommit(listener)
  worker.start()
  enqueue('a')
  enqueue('a')
  enqueue('b')
  worker.wake()
  await Promise.resolve()
  expect(run.mock.calls.map(([p]) => p)).toEqual(concurrency === 1 ? ['a'] : ['a', 'b'])
  while (
    releases.length ||
    storage.nextEffectDueAt() !== null ||
    storage.listRunningEffects().length
  ) {
    for (const release of releases.splice(0)) release()
    await Promise.resolve()
  }
  await worker.idle()
  expect(run).toHaveBeenCalledTimes(3)
  expect(listener).toHaveBeenCalledTimes(3)
  expect(listener.mock.calls[0]?.[0].events).toHaveLength(2)
  expect(storage.findReceipt('effect:1:0')).toMatchObject({ result: { kind: 'effect', id: '1' } })
})
test('caps exponential retries at one minute', () =>
  expect(Array.from({ length: 8 }, (_, i) => defaultBackoff(i + 1))).toEqual([
    1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000,
  ]))
test('schedules one timer and keeps the next lane item behind retries', async () => {
  const run = vi.fn(async () => {
      throw Error('unavailable')
    }),
    onFailed = vi.fn(() => [{ type: 'finish', payload: 'failed' }])
  const { worker, storage, enqueue, advance, callbacks } = setup({ run, onFailed })
  const fail = vi.spyOn(storage, 'failEffect')
  enqueue('a')
  enqueue('a')
  worker.start()
  for (const delay of [1000, 2000, 4000, 8000]) {
    await worker.idle()
    expect(callbacks.size).toBe(1)
    advance(delay - 1)
    const count = run.mock.calls.length
    await worker.idle()
    expect(run).toHaveBeenCalledTimes(count)
    advance(1)
  }
  await worker.idle()
  expect(onFailed).toHaveBeenCalledOnce()
  expect(fail).toHaveBeenCalledWith(1, expect.stringContaining('unavailable'))
  expect(run).toHaveBeenCalledTimes(6)
  expect(storage.findReceipt('effect:1:0')?.outcome).toBe('accepted')
})
test('fails unknown handlers immediately', async () => {
  const { worker, storage, enqueue } = setup({ run: async () => [] })
  const fail = vi.spyOn(storage, 'failEffect')
  enqueue('a', 'other')
  worker.start()
  await worker.idle()
  expect(fail).toHaveBeenCalledWith(1, 'no_handler')
})
test.each(['ok', 'throw'])(
  'recovers interrupted work atomically with %s compensation',
  async (payload) => {
    const run = vi.fn(async () => [])
    const { worker, storage, enqueue, core, logger } = setup({
      run,
      onAbandoned: () => ['ok', payload].map((p) => ({ type: 'finish', payload: p })),
    })
    const fail = vi.spyOn(storage, 'failEffect'),
      abandon = vi.spyOn(storage, 'abandonEffect')
    enqueue('a')
    storage.claimEffects({ now: 100, limit: 1 })
    worker.start()
    await worker.idle()
    expect(run).not.toHaveBeenCalled()
    expect(abandon).toHaveBeenCalledWith(1)
    if (payload === 'throw') {
      expect(fail).toHaveBeenCalledWith(1, 'settle_failed')
      expect(core.position()).toBe(0)
      expect(storage.findReceipt('effect:1:0')).toBeNull()
      expect(logger.error).toHaveBeenCalledOnce()
    } else expect(core.position()).toBe(2)
    expect(storage.listRunningEffects()).toEqual([])
  },
)
test('cancels active work and ignores a result after the grace period', async () => {
  const deferred = Promise.withResolvers<EffectCommand[]>(),
    cancelled = vi.fn()
  const { worker, storage, enqueue, advance } = setup(
    {
      run: (_, ctx) => {
        ctx.cancel.onCancel(cancelled)
        return deferred.promise
      },
    },
    1,
  )
  enqueue('a')
  enqueue('b')
  worker.start()
  await Promise.resolve()
  const stopped = worker.stop(10)
  expect(cancelled).toHaveBeenCalledOnce()
  advance(10)
  await stopped
  deferred.resolve([{ type: 'finish', payload: 'late' }])
  await Promise.resolve()
  expect(storage.listRunningEffects()).toHaveLength(1)
  expect(storage.findReceipt('effect:1:0')).toBeNull()
  expect(storage.nextEffectDueAt()).toBe(100)
})
test.each([1, 5])(
  'leaves work that fails on cancellation for the next start, maxAttempts %i',
  async (maxAttempts) => {
    const onFailed = vi.fn(() => []),
      onAbandoned = vi.fn(() => [{ type: 'finish', payload: 'abandoned' }])
    const { worker, storage, enqueue, callbacks } = setup({
      maxAttempts,
      onFailed,
      onAbandoned,
      run: (_, ctx) =>
        new Promise<EffectCommand[]>((_resolve, reject) =>
          ctx.cancel.onCancel(() => reject(Error('cancelled'))),
        ),
    })
    const retry = vi.spyOn(storage, 'retryEffect'),
      fail = vi.spyOn(storage, 'failEffect')
    enqueue('a')
    worker.start()
    await Promise.resolve()
    await worker.stop(10)
    expect(onFailed).not.toHaveBeenCalled()
    expect(retry).not.toHaveBeenCalled()
    expect(fail).not.toHaveBeenCalled()
    expect(storage.listRunningEffects()).toHaveLength(1)
    expect(callbacks.size).toBe(0)
    worker.start()
    expect(onAbandoned).toHaveBeenCalledExactlyOnceWith('a')
    expect(storage.listRunningEffects()).toEqual([])
    expect(storage.findReceipt('effect:1:0')?.outcome).toBe('accepted')
  },
)
test('settles work that succeeds within the grace period', async () => {
  const { worker, storage, enqueue, callbacks } = setup({
    run: (_, ctx) =>
      new Promise<EffectCommand[]>((resolve) =>
        ctx.cancel.onCancel(() => resolve([{ type: 'finish', payload: 'done' }])),
      ),
  })
  const complete = vi.spyOn(storage, 'completeEffect')
  enqueue('a')
  worker.start()
  await Promise.resolve()
  await worker.stop(10)
  expect(complete).toHaveBeenCalledExactlyOnceWith(1)
  expect(storage.listRunningEffects()).toEqual([])
  expect(storage.findReceipt('effect:1:0')?.outcome).toBe('accepted')
  expect(callbacks.size).toBe(0)
})
