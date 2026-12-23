import { test, expect, vi } from 'vitest'
import { z } from 'zod'
import { command, type DomainModule } from './types.ts'
import { createMemoryStorage } from './memory-storage.ts'
import { createEventCore } from './engine.ts'
function setup() {
  const storage = createMemoryStorage(),
    logger = { warn: vi.fn(), error: vi.fn() }
  const counter: DomainModule = {
    name: 'counter',
    events: { increment: { version: 2, data: z.number() } },
    commands: {
      count: command(z.string(), (mode) => {
        if (mode === 'throw') throw Error('decision')
        if (mode === 'reject') return { kind: 'reject', code: 'denied', message: 'Denied' }
        if (mode === 'effect-only')
          return {
            kind: 'accept',
            events: [],
            effects: [{ lane: 'a', type: 'work', payload: null }],
          }
        return {
          kind: 'accept',
          events: (mode === 'empty' ? [] : [1, mode === 'invalid' ? 'bad' : 2]).map((data) => ({
            type: 'increment',
            stream: 'total',
            data,
          })),
          result: 3,
        }
      }),
    },
    project(_, read) {
      return [
        {
          op: 'upsert',
          collection: 'counts',
          entity: { id: 'one', count: Number(read.get('counts', 'one')?.count ?? 0) + 1 },
        },
      ]
    },
  }
  const core = createEventCore({
    storage,
    modules: [counter],
    clock: { now: () => 10 },
    newId: () => '',
    logger,
  })
  const run = (payload: unknown, type = 'count', id = 'one') =>
    core.execute({ id, type, payload, actor: { kind: 'user', id: 'me' } })
  return { storage, core, run, logger }
}
test('projects consecutive events before storing the receipt', () => {
  const { run, storage } = setup()
  expect(run('ok')).toEqual({ status: 'accepted', position: 2, result: 3, duplicate: false })
  expect(storage.get('counts', 'one')?.count).toBe(2)
  expect(storage.findReceipt('one')).toMatchObject({ outcome: 'accepted', position: 2 })
})
test('records a domain rejection', () => {
  const { run, storage } = setup()
  expect(run('reject')).toMatchObject({ code: 'denied' })
  expect(storage.findReceipt('one')?.outcome).toBe('rejected')
  expect(storage.position()).toBe(0)
})
test('declines invalid input before recording a receipt', () => {
  const { run, storage } = setup()
  expect(run(null)).toMatchObject({ code: 'invalid_payload' })
  expect(run('ok', 'missing')).toMatchObject({ code: 'unknown_command' })
  expect(storage.findReceipt('one')).toBeNull()
})
test.each(['throw', 'invalid'])('rolls back %s', (mode) => {
  const { run, storage } = setup()
  expect(() => run(mode)).toThrow()
  expect(storage.position()).toBe(0)
  expect(storage.list('counts')).toEqual([])
  expect(storage.findReceipt('one')).toBeNull()
})
test.each(['ok', 'reject'])('replays the receipt for %s', (mode) => {
  const { run, core } = setup()
  expect(core.findOutcome('one', 'count')).toBeNull()
  const first = run(mode),
    position = core.position()
  expect(run('throw')).toEqual({ ...first, duplicate: true })
  expect(core.findOutcome('one', 'count')).toEqual({ ...first, duplicate: true })
  expect(core.position()).toBe(position)
  expect(core.findOutcome('one', 'other')).toMatchObject({ code: 'duplicate_command_id' })
  expect(run('ok', 'other')).toMatchObject({ code: 'duplicate_command_id' })
})
test('publishes committed changes and isolates listener errors', () => {
  const { core, run, logger, storage } = setup()
  const listener = vi.fn(() => expect(storage.findReceipt('one')).toBeTruthy())
  core.onCommit(() => {
    throw Error('listener')
  })
  const off = core.onCommit(listener)
  run('reject', 'count', 'reject')
  run('empty', 'count', 'empty')
  expect(listener).not.toHaveBeenCalled()
  run('ok')
  expect(listener).toHaveBeenCalledExactlyOnceWith({
    position: 2,
    events: [expect.objectContaining({ position: 1 }), expect.objectContaining({ position: 2 })],
    ops: [expect.anything(), expect.anything()],
  })
  expect(logger.error).toHaveBeenCalledOnce()
  off()
  run('ok', 'count', 'two')
  expect(listener).toHaveBeenCalledOnce()
})
test('uses committed event positions without another storage read', () => {
  const { core, run, storage } = setup()
  const originalTransaction = storage.transaction
  const originalPosition = storage.position
  let inTransaction = false
  storage.transaction = (operation) =>
    originalTransaction(() => {
      inTransaction = true
      try {
        return operation()
      } finally {
        inTransaction = false
      }
    })
  storage.position = () => {
    if (!inTransaction) throw Error('Unavailable outside the transaction')
    return originalPosition()
  }
  const published: Array<{ position: number; events: number[] }> = []
  core.onCommit(({ position, events }) => {
    published.push({ position, events: events.map((event) => event.position) })
  })
  expect(run('ok')).toMatchObject({ status: 'accepted', position: 2 })
  expect(run('throw')).toMatchObject({ status: 'accepted', position: 2, duplicate: true })
  expect(run('empty', 'count', 'empty')).toMatchObject({ status: 'accepted', position: 2 })
  expect(run('reject', 'count', 'reject')).toMatchObject({ status: 'rejected' })
  expect(() => run('invalid', 'count', 'rollback')).toThrow()
  expect(storage.findReceipt('rollback')).toBeNull()
  expect(published).toEqual([{ position: 2, events: [1, 2] }])

  storage.enqueueEffects([{ lane: 'a', type: 'work', payload: null }], { now: 10 })
  const [effect] = storage.claimEffects({ now: 10, limit: 1 })
  if (!effect) throw Error('Missing synthetic effect')
  core.settleEffect({
    effectId: effect.id,
    outcome: 'done',
    commands: [
      { type: 'count', payload: 'ok' },
      { type: 'count', payload: 'empty' },
      { type: 'count', payload: 'ok' },
    ],
  })
  expect(published).toEqual([
    { position: 2, events: [1, 2] },
    { position: 6, events: [3, 4, 5, 6] },
  ])
})

test('logs rejected effect commands and still settles the effect', () => {
  const { core, storage, logger } = setup()
  storage.enqueueEffects([{ lane: 'a', type: 'work', payload: null }], { now: 10 })
  storage.claimEffects({ now: 10, limit: 1 })
  const complete = vi.spyOn(storage, 'completeEffect')
  core.settleEffect({
    effectId: 1,
    outcome: 'done',
    commands: [
      { type: 'missing', payload: 'ok' },
      { type: 'count', payload: null },
      { type: 'count', payload: 'reject' },
    ],
  })
  const details = (index: number, type: string, code: string, message: string) => ({
    effectId: 1,
    index,
    type,
    code,
    message,
  })
  expect(logger.error.mock.calls.map((call) => call[1])).toEqual([
    details(0, 'missing', 'unknown_command', 'Unknown command'),
    details(1, 'count', 'invalid_payload', 'Invalid payload'),
  ])
  expect(logger.warn.mock.calls.map((call) => call[1])).toEqual([
    details(2, 'count', 'denied', 'Denied'),
  ])
  expect(complete).toHaveBeenCalledExactlyOnceWith(1)
  expect(storage.listRunningEffects()).toEqual([])
})
test('logs a reused effect command ID as an error', () => {
  const { core, storage, logger, run } = setup()
  run('reject', 'count', 'effect:1:0')
  storage.enqueueEffects([{ lane: 'a', type: 'work', payload: null }], { now: 10 })
  storage.claimEffects({ now: 10, limit: 1 })
  core.settleEffect({
    effectId: 1,
    outcome: 'done',
    commands: [{ type: 'other', payload: null }],
  })
  expect(logger.error).toHaveBeenCalledExactlyOnceWith(
    expect.any(String),
    expect.objectContaining({ code: 'duplicate_command_id' }),
  )
})
test('refuses to enqueue an effect without an event', () => {
  const { run, storage } = setup()
  expect(() => run('effect-only')).toThrow('Effects require at least one event')
  expect(storage.findReceipt('one')).toBeNull()
  expect(storage.nextEffectDueAt()).toBeNull()
  expect(storage.position()).toBe(0)
})
