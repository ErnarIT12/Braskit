import { describe, expect, test } from 'vitest'
import type { Observation } from './observe.ts'
import {
  itemId,
  message,
  ready,
  setup,
  textItem,
  toolItem,
  usage,
  uuid,
  type ProviderItem,
} from '../test/observed-session.ts'

describe('who may report what the provider does', () => {
  test('is not a person', () => {
    const { run, send, sessionId, session, events, reset } = setup()
    send(1)
    reset()
    const observation = { type: 'delivered', messageId: message(1) }
    expect(run('agent.observe', { sessionId, observation })).toMatchObject({
      status: 'rejected',
      code: 'forbidden_actor',
    })
    expect([events, session().status]).toEqual([[], 'starting'])
  })

  test('may report late about a deleted session', () => {
    const { accept, observe, sessionId, events, effects, reset, send } = setup()
    send(1)
    accept('agent.session.delete', { sessionId })
    reset()
    const late: Observation[] = [
      ready,
      { type: 'delivered', messageId: message(1) },
      { type: 'accepted', messageIds: [message(1)] },
      { type: 'delivery_failed', messageId: message(1), reason: 'late' },
      { type: 'turn_started', turnId: uuid(1) },
      { type: 'item', item: textItem(sessionId) },
      { type: 'tool_completed', itemId: itemId(2), status: 'ok', output: null, truncated: false },
      {
        type: 'turn_completed',
        turnId: uuid(1),
        outcome: 'success',
        durationMs: null,
        usage: null,
        totalCostUsd: null,
        error: null,
      },
      { type: 'config_applied', applied: { model: 'opus' } },
    ]
    for (const observation of late)
      expect(observe(observation)).toMatchObject({ status: 'accepted' })
    expect([events, effects]).toEqual([[], []])
  })

  test('may only add the items a provider makes, to its own session', () => {
    const { observe, sessionId, events } = setup()
    const wrong = [
      textItem(uuid(7)),
      { ...toolItem(sessionId), status: 'ok' },
      { ...textItem(sessionId), kind: 'user_message', messageId: itemId(1) },
    ] as ProviderItem[]
    for (const item of wrong)
      expect(observe({ type: 'item', item })).toMatchObject({ code: 'invalid_payload' })
    expect(events).toEqual([])
  })

  test('is told that requests, stalls, failures and stops are not recorded yet', () => {
    const { observe, events } = setup()
    expect(observe({ type: 'stopped', reason: 'user' })).toMatchObject({
      status: 'rejected',
      code: 'unsupported_observation',
    })
    expect(events).toEqual([])
  })
})

describe('the delivery of a message', () => {
  test('is sent once the provider has taken it', () => {
    const { send, delivered, item, session, events, reset } = setup()
    send(1)
    send(2, 'queue')
    reset()
    delivered(1)
    expect(events.map((e) => [e.type, e.data])).toEqual([
      [
        'agent.message_delivery',
        { sessionId: session().id, messageId: message(1), delivery: 'sent', reason: null },
      ],
    ])
    expect(item(1)).toMatchObject({ delivery: 'sent', turnId: session().activeTurnId })
    expect(session()).toMatchObject({ status: 'starting', queue: { count: 1, paused: false } })
    reset()
    delivered(1)
    expect(events).toEqual([])
  })

  test.each(['sending', 'sent'])('is accepted once from %s', (from) => {
    const { send, delivered, accepted, item, session, events, reset } = setup()
    send(1)
    if (from === 'sent') delivered(1)
    reset()
    accepted(1, 1)
    expect(item(1)).toMatchObject({ delivery: 'accepted', deliveryReason: null })
    expect(events).toHaveLength(1)
    expect(session().status).toBe('starting')
    reset()
    accepted(1)
    delivered(1)
    expect(events).toEqual([])
  })

  test('is not accepted until the provider says so', () => {
    const { send, delivered, start, item } = setup()
    send(1)
    delivered(1)
    start()
    expect(item(1).delivery).toBe('sent')
  })

  test('is accepted for several messages at once', () => {
    const { running, send, accepted, item, events } = setup()
    running()
    send(1, 'steer')
    send(2, 'steer')
    events.length = 0
    accepted(1, 2, 9)
    expect([item(1).delivery, item(2).delivery]).toEqual(['accepted', 'accepted'])
    expect(events).toHaveLength(2)
  })

  test('is only reported for a message of the session that is on its way', () => {
    const { running, open, send, accept, delivered, accepted, deliveryFailed, ...rest } = setup()
    const { sessionId, item, events, reset } = rest
    const other = open()
    running()
    send(1, 'queue')
    send(2, 'queue')
    accept('agent.message.cancel', { sessionId, messageId: message(2) })
    send(3, 'turn', other)
    reset()
    for (const n of [1, 2, 3, 9]) {
      delivered(n)
      accepted(n)
      deliveryFailed(n)
    }
    expect(events).toEqual([])
    expect([1, 2, 3].map((n) => item(n).delivery)).toEqual(['queued', 'cancelled', 'sending'])
  })
})

describe('a message the provider did not take', () => {
  test.each(['sending', 'sent'])('fails a turn that has not started, from %s', (from) => {
    const test = setup()
    const { send, delivered, deliveryFailed, session, item, turnEnds, activeTurn } = test
    send(1)
    if (from === 'sent') delivered(1)
    const turnId = activeTurn()
    send(2, 'queue')
    test.reset()
    deliveryFailed(1, 'broken pipe')
    expect(test.types()).toEqual([
      'agent.message_delivery',
      'agent.turn_completed',
      'agent.session_failed',
      'agent.queue_paused',
    ])
    expect(test.effects).toEqual([])
    expect(item(1)).toMatchObject({ delivery: 'failed', deliveryReason: 'broken pipe' })
    expect(item(2).delivery).toBe('queued')
    expect(turnEnds()).toEqual([
      expect.objectContaining({
        turnId,
        seq: 2,
        outcome: 'failed',
        durationMs: null,
        usage: null,
        costUsd: null,
        error: { code: 'delivery_failed', message: 'broken pipe' },
      }),
    ])
    expect(session()).toMatchObject({
      status: 'error',
      activeTurnId: null,
      nextSeq: 3,
      queue: { count: 1, paused: true },
      lastError: { code: 'delivery_failed', message: 'broken pipe', retryable: true },
    })
    test.reset()
    deliveryFailed(1)
    expect(test.events).toEqual([])
  })

  test('does not pause an empty queue', () => {
    const { send, deliveryFailed, session, types, reset } = setup()
    send(1)
    reset()
    deliveryFailed(1)
    expect(types()).not.toContain('agent.queue_paused')
    expect(session()).toMatchObject({ status: 'error', queue: { count: 0, paused: false } })
  })

  test('fails the turn of a queued message too', () => {
    const { running, send, end, deliveryFailed, session, turnEnds } = setup()
    running()
    send(1, 'queue')
    end()
    deliveryFailed(1)
    expect(session()).toMatchObject({ status: 'error', activeTurnId: null })
    expect(turnEnds().map((x) => x.outcome)).toEqual(['success', 'failed'])
  })

  test.each(['running', 'interrupting'])('only fails a steer in a %s turn', (status) => {
    const { running, send, accept, sessionId, deliveryFailed, session, item, types, reset } =
      setup()
    const turnId = running()
    send(1, 'steer')
    if (status === 'interrupting') accept('agent.turn.interrupt', { sessionId })
    reset()
    deliveryFailed(1, 'too late')
    expect(types()).toEqual(['agent.message_delivery'])
    expect(item(1)).toMatchObject({ delivery: 'failed', deliveryReason: 'too late' })
    expect(session()).toMatchObject({ status, activeTurnId: turnId, lastError: null })
  })

  test('only fails a steer in a turn that has not started', () => {
    const { send, force, deliveryFailed, session, item, types, reset, activeTurn } = setup()
    send(1)
    const turnId = activeTurn()
    // No observation stalls a turn yet, so the session is put into that state.
    force({ status: 'stalled' })
    send(2, 'steer')
    reset()
    deliveryFailed(2)
    expect(types()).toEqual(['agent.message_delivery'])
    expect(item(2).delivery).toBe('failed')
    expect(session()).toMatchObject({ status: 'stalled', activeTurnId: turnId })
  })
})

// Where the turn of a message can be while that message is still on its way.
const unstarted = ['starting', 'interrupting', 'awaiting_human', 'stalled'] as const
const underway = ['running', 'interrupting', 'awaiting_human', 'stalled'] as const
const states = [
  ...unstarted.map((status) => ({ status, started: false })),
  ...underway.map((status) => ({ status, started: true })),
]
const matrix = states.flatMap((state) =>
  (['sending', 'sent'] as const).map((from) => ({
    ...state,
    from,
    turn: state.started ? 'started' : 'unstarted',
  })),
)

describe('a failed delivery of the message that opens a turn', () => {
  test.each(matrix)('from $from, $turn turn $status', ({ status, started, from }) => {
    const test = setup()
    const { send, delivered, start, accept, sessionId, force, session, turnEnds } = test
    send(1)
    if (from === 'sent') delivered(1)
    const turnId = test.activeTurn()
    if (started) start()
    if (status === 'interrupting') accept('agent.turn.interrupt', { sessionId })
    // No observation reaches these states yet, so the session is put into them.
    if (status === 'awaiting_human' || status === 'stalled') force({ status })
    expect(session().status).toBe(status)
    test.reset()
    test.deliveryFailed(1)
    expect(test.item(1).delivery).toBe('failed')
    if (started) {
      expect(test.types()).toEqual(['agent.message_delivery'])
      expect(turnEnds()).toEqual([])
      expect(session()).toMatchObject({ status, activeTurnId: turnId, lastError: null })
      return
    }
    expect(test.types()).toEqual([
      'agent.message_delivery',
      'agent.turn_completed',
      'agent.session_failed',
    ])
    expect(turnEnds().map((x) => [x.turnId, x.outcome])).toEqual([[turnId, 'failed']])
    expect(session()).toMatchObject({
      status: 'error',
      activeTurnId: null,
      activeTurnStartedAt: null,
    })
  })
})

describe('a turn interrupted around its start', () => {
  test.each(['before', 'after'])('goes on when interrupted %s the start', (when) => {
    const test = setup()
    const { send, start, accept, sessionId, session, item, end } = test
    send(1)
    const turnId = test.activeTurn()
    if (when === 'before') accept('agent.turn.interrupt', { sessionId })
    test.reset()
    start()
    expect(test.types()).toEqual(['agent.turn_started'])
    const startedAt = test.time()
    send(2, 'break')
    expect(session()).toMatchObject({ status: 'interrupting', activeTurnStartedAt: startedAt })

    test.reset()
    test.deliveryFailed(1)
    expect(test.types()).toEqual(['agent.message_delivery'])
    expect(session()).toMatchObject({ status: 'interrupting', activeTurnId: turnId })

    end({ outcome: 'interrupted', usage, totalCostUsd: 0.5 })
    expect(session()).toMatchObject({
      status: 'starting',
      activeTurnStartedAt: null,
      usage: { ...usage, costUsd: 0.5, turns: 1 },
      queue: { count: 0, paused: false },
    })
    expect(item(2)).toMatchObject({ delivery: 'sending', turnId: session().activeTurnId })
    expect(test.turnEnds().map((x) => x.turnId)).toEqual([turnId])
  })
})
