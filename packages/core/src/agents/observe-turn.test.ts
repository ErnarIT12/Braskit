import { describe, expect, test } from 'vitest'
import type { Observation } from './observe.ts'
import { message, setup, usage, uuid } from '../test/observed-session.ts'

describe('the start of a turn', () => {
  test('makes the session run once', () => {
    const { send, start, observe, session, events, reset, types, activeTurn, time } = setup()
    send(1)
    reset()
    observe({ type: 'turn_started', turnId: uuid(77) })
    expect(events).toEqual([])
    expect(session().activeTurnStartedAt).toBeNull()
    start()
    const startedAt = time()
    expect(types()).toEqual(['agent.turn_started'])
    expect(session()).toMatchObject({
      status: 'running',
      activeTurnId: activeTurn(),
      activeTurnStartedAt: startedAt,
    })
    reset()
    start()
    expect(events).toEqual([])
    expect(session().activeTurnStartedAt).toBe(startedAt)
  })

  test.each(['interrupting', 'awaiting_human', 'stalled'] as const)(
    'is recorded without changing a session that is %s',
    (status) => {
      const { send, start, force, session, events, reset, types, time } = setup()
      send(1)
      force({ status })
      reset()
      start()
      expect(types()).toEqual(['agent.turn_started'])
      expect(session()).toMatchObject({ status, activeTurnStartedAt: time() })
      reset()
      start()
      expect(events).toEqual([])
    },
  )
})

describe('the end of a turn', () => {
  test('closes it with a turn_end item', () => {
    const test = setup()
    const turnId = test.running()
    test.force({ stalled: { phase: 'stream', since: new Date(0).toISOString() } })
    const error = { code: 'max_turns', message: 'Too many turns' }
    test.end({ outcome: 'interrupted', durationMs: 25, usage, totalCostUsd: 0.5, error })
    expect(test.types()).toEqual(['agent.turn_completed'])
    expect(test.effects).toEqual([])
    expect(test.turnEnds()).toEqual([
      {
        id: expect.any(String),
        sessionId: test.sessionId,
        turnId,
        seq: 1,
        createdAt: test.time(),
        parentToolCallItemId: null,
        kind: 'turn_end',
        outcome: 'interrupted',
        durationMs: 25,
        usage,
        costUsd: 0.5,
        error,
      },
    ])
    expect(test.session()).toMatchObject({
      status: 'idle',
      activeTurnId: null,
      activeTurnStartedAt: null,
      stalled: null,
      nextSeq: 2,
      usage: { ...usage, costUsd: 0.5, turns: 1 },
      lastActivityAt: test.time(),
    })
  })

  test('is reported once, and only for the active turn', () => {
    const { running, end, observe, completion, events, reset } = setup()
    running()
    observe({ ...completion(), turnId: uuid(77) } as Observation)
    expect(events).toEqual([])
    const last = completion()
    end()
    reset()
    observe(last)
    expect(events).toEqual([])
  })

  test('adds the usage of turns and keeps the latest total cost', () => {
    const { send, end, session } = setup()
    send(1)
    end({ usage, totalCostUsd: 0.5 })
    send(2)
    end({ usage, totalCostUsd: 0.8 })
    send(3)
    end()
    expect(session().usage).toEqual({
      inputTokens: 2,
      outputTokens: 4,
      cacheReadTokens: 6,
      cacheWriteTokens: 8,
      costUsd: 0.8,
      turns: 3,
    })
  })

  test('fails the messages the provider never accepted', () => {
    const { running, send, delivered, accepted, end, item, session } = setup()
    running()
    send(1, 'steer')
    send(2, 'steer')
    send(3, 'steer')
    delivered(2)
    accepted(3)
    end()
    expect([0, 1, 2, 3].map((n) => [item(n).delivery, item(n).deliveryReason])).toEqual([
      ['accepted', null],
      ['failed', 'turn_ended'],
      ['failed', 'turn_ended'],
      ['accepted', null],
    ])
    expect(session().queue.count).toBe(0)
  })

  test.each(['success', 'interrupted'] as const)(
    'delivers the next message in the same step after %s',
    (outcome) => {
      const test = setup()
      const turnId = test.running()
      test.send(1, 'queue')
      test.send(2, 'queue')
      test.reset()
      test.end({ outcome })
      const next = test.item(1).turnId
      expect(next).not.toBe(turnId)
      expect(test.types()).toEqual(['agent.turn_completed', 'agent.message_delivery'])
      expect(new Set(test.events.map((e) => e.commandId)).size).toBe(1)
      expect(test.effects).toEqual([
        {
          type: 'agent.deliver',
          lane: 'agent:' + test.sessionId,
          payload: {
            sessionId: test.sessionId,
            messageId: message(1),
            turnId: next,
            delivery: 'turn',
          },
        },
      ])
      expect(test.item(1).delivery).toBe('sending')
      expect(test.item(2).delivery).toBe('queued')
      expect(test.session()).toMatchObject({
        status: 'starting',
        activeTurnId: next,
        queue: { count: 1, paused: false },
      })
    },
  )

  test('pauses the queue after a failure instead of sending the next message', () => {
    const { running, send, end, session, item, types, effects, reset } = setup()
    running()
    send(1, 'queue')
    reset()
    end({ outcome: 'failed' })
    expect(types()).toEqual(['agent.turn_completed', 'agent.queue_paused'])
    expect(effects).toEqual([])
    expect(item(1).delivery).toBe('queued')
    expect(session()).toMatchObject({ status: 'idle', queue: { count: 1, paused: true } })
  })

  test('keeps a break message back when the turn it broke into fails', () => {
    const { running, send, end, session, item, types, effects, reset } = setup()
    running()
    send(1, 'queue')
    send(2, 'break')
    reset()
    end({ outcome: 'failed' })
    expect(types()).toEqual(['agent.turn_completed', 'agent.queue_paused'])
    expect(effects).toEqual([])
    expect([item(1).delivery, item(2).delivery]).toEqual(['queued', 'queued'])
    expect(session()).toMatchObject({
      status: 'idle',
      lastError: null,
      queue: { count: 2, paused: true },
    })
  })

  test('does not pause an empty queue after a failure', () => {
    const { running, end, session, types } = setup()
    running()
    end({ outcome: 'failed' })
    expect(types()).toEqual(['agent.turn_completed'])
    expect(session().queue).toEqual({ count: 0, paused: false })
  })
})

describe('a break message while the queue is paused', () => {
  // Message 1 waits in a paused queue, and the turn of message 2 is running.
  function paused() {
    const test = setup()
    test.running()
    test.send(1, 'queue')
    test.end({ outcome: 'failed' })
    test.running(2)
    return test
  }

  test.each(['interrupted', 'success'] as const)('goes out after a turn that was %s', (outcome) => {
    const test = paused()
    test.send(3, 'break')
    test.reset()
    test.end({ outcome })
    expect(test.types()).toEqual(['agent.turn_completed', 'agent.message_delivery'])
    expect(test.effects).toHaveLength(1)
    expect(test.item(3).delivery).toBe('sending')
    expect(test.item(1).delivery).toBe('queued')
    expect(test.session()).toMatchObject({ status: 'starting', queue: { count: 1, paused: true } })
    test.end()
    expect(test.item(1).delivery).toBe('queued')
    expect(test.session()).toMatchObject({ status: 'idle', queue: { count: 1, paused: true } })
  })

  test('waits when the turn failed', () => {
    const test = paused()
    test.send(3, 'break')
    test.reset()
    test.end({ outcome: 'failed' })
    expect(test.types()).toEqual(['agent.turn_completed'])
    expect(test.session()).toMatchObject({ status: 'idle', queue: { count: 2, paused: true } })
  })

  test('waits when it was sent before the turn that ends', () => {
    const test = setup()
    test.running()
    test.send(1, 'break')
    test.end({ outcome: 'failed' })
    test.running(2)
    test.end()
    expect(test.item(1).delivery).toBe('queued')
    expect(test.session()).toMatchObject({ status: 'idle', queue: { count: 1, paused: true } })
  })

  test('is told apart from a message that only waits its turn', () => {
    const test = paused()
    test.send(3, 'queue')
    test.accept('agent.message.cancel', { sessionId: test.sessionId, messageId: message(1) })
    test.end()
    expect(test.item(3).delivery).toBe('queued')
    expect(test.session()).toMatchObject({ status: 'idle', queue: { count: 1, paused: true } })
  })

  test('is compared with the message that opened the turn, not with a later steer', () => {
    const test = paused()
    test.send(3, 'break')
    test.force({ status: 'running' })
    test.send(4, 'steer')
    test.end()
    expect(test.item(3).delivery).toBe('sending')
  })

  test('takes the pause with it when it was the last message', () => {
    const test = paused()
    test.send(3, 'break')
    test.accept('agent.message.cancel', { sessionId: test.sessionId, messageId: message(1) })
    expect(test.session().queue).toEqual({ count: 1, paused: true })
    test.end()
    expect(test.session()).toMatchObject({ status: 'starting', queue: { count: 0, paused: false } })
  })

  test('leaves no pause behind when the last message is cancelled', () => {
    const test = paused()
    test.accept('agent.message.cancel', { sessionId: test.sessionId, messageId: message(1) })
    expect(test.session().queue).toEqual({ count: 0, paused: false })
  })
})

describe('a new turn', () => {
  const past = new Date(0).toISOString()
  const left = { stalled: { phase: 'stream', since: past }, activeTurnStartedAt: past }
  const fresh = { status: 'starting', stalled: null, activeTurnStartedAt: null }

  test('forgets the error, the stall and the start of the previous one', () => {
    const { send, deliveryFailed, force, session } = setup()
    send(1)
    deliveryFailed(1)
    force(left)
    send(2)
    expect(session()).toMatchObject({ ...fresh, lastError: null })
  })

  test('forgets them when it takes a queued message', () => {
    const { running, send, end, accept, sessionId, force, session } = setup()
    running()
    send(1, 'queue')
    end({ outcome: 'failed' })
    force(left)
    accept('agent.queue.resume', { sessionId })
    expect(session()).toMatchObject(fresh)
  })
})
