import { test, expect, vi } from 'vitest'
import { z } from 'zod'
import { command, type EffectCommand } from './types.ts'
import { createEventCore } from './engine.ts'
import { createMemoryStorage } from './memory-storage.ts'
import { createEffectWorker, type EffectHandler } from './effects.ts'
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
    for (const [key, timer] of [...callbacks])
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
