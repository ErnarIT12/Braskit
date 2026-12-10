import { expect, test } from 'vitest'
import { itemId, message, ready, setup, textItem } from '../test/observed-session.ts'

test('runs a session through a full queue', () => {
  const test = setup()
  const { observe, send, item, items, session, effects, sessionId, activeTurn } = test
  const { delivered, accepted, start, end } = test
  const turns: string[] = []
  // The provider takes message `n` that opens a turn and starts working on it.
  const work = (n: number) => {
    turns.push(activeTurn())
    expect(item(n)).toMatchObject({ delivery: 'sending', turnId: activeTurn() })
    expect(session().status).toBe('starting')
    delivered(n)
    start()
    accepted(n)
    observe({ type: 'item', item: textItem(sessionId, { id: itemId(n), turnId: activeTurn() }) })
    expect(session()).toMatchObject({ status: 'running' })
    expect(session().activeTurnStartedAt).not.toBeNull()
  }

  send(0)
  observe(ready)
  work(0)
  send(1, 'steer')
  delivered(1)
  accepted(1)
  send(2, 'queue')
  send(3, 'queue')
  send(4, 'break')
  expect(session()).toMatchObject({ status: 'interrupting', queue: { count: 3, paused: false } })
  end({ outcome: 'interrupted' })
  work(4)
  end()
  work(2)
  end()
  work(3)
  end()

  expect(session()).toMatchObject({
    status: 'idle',
    activeTurnId: null,
    queue: { count: 0, paused: false },
    nextSeq: 13,
    usage: { turns: 4 },
  })
  expect([0, 1, 2, 3, 4].map((n) => item(n).delivery)).toEqual(Array(5).fill('accepted'))
  // Every message went to the provider once, a break message before the queue.
  expect(
    effects.map((effect) => {
      const { messageId, delivery } = effect.payload as { messageId?: string; delivery?: string }
      return [effect.type, messageId, delivery]
    }),
  ).toEqual([
    ['agent.deliver', message(0), 'turn'],
    ['agent.deliver', message(1), 'steer'],
    ['agent.interrupt', undefined, undefined],
    ['agent.deliver', message(4), 'turn'],
    ['agent.deliver', message(2), 'turn'],
    ['agent.deliver', message(3), 'turn'],
  ])
  expect(new Set(turns).size).toBe(4)
  // A message keeps the place where it was written; what the provider adds follows.
  const [first, second, third, fourth] = turns
  expect(items().map((x) => [x.seq, x.kind, x.turnId])).toEqual([
    [0, 'user_message', first],
    [1, 'assistant_text', first],
    [2, 'user_message', first],
    [3, 'user_message', third],
    [4, 'user_message', fourth],
    [5, 'user_message', second],
    [6, 'turn_end', first],
    [7, 'assistant_text', second],
    [8, 'turn_end', second],
    [9, 'assistant_text', third],
    [10, 'turn_end', third],
    [11, 'assistant_text', fourth],
    [12, 'turn_end', fourth],
  ])
  expect(test.turnEnds().map((x) => x.outcome)).toEqual([
    'interrupted',
    'success',
    'success',
    'success',
  ])
})
