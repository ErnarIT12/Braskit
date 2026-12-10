import { describe, expect, test, vi } from 'vitest'
import { AGENT_ITEMS_COLLECTION, AGENT_SESSIONS_COLLECTION, AgentItem } from '@braskit/contracts'
import { createMemoryStorage } from '../memory-storage.ts'
import { agentsModule } from './module.ts'
import { projectAgentEvent } from './project.ts'
import {
  itemId,
  message,
  ready,
  setup,
  textItem,
  toolItem,
  usage,
  uuid,
  applied,
  type ProviderItem,
} from '../test/observed-session.ts'

describe('what the provider adds to the transcript', () => {
  const kinds: Array<Partial<ProviderItem>> = [
    { kind: 'assistant_text' },
    { kind: 'thinking' },
    { kind: 'notice', level: 'warning', code: 'api_retry', message: 'Retrying', data: null },
  ] as Array<Partial<ProviderItem>>

  test.each([...kinds, null])('is numbered by the core: %o', (changes) => {
    const { observe, sessionId, items, session, time, force, types, reset } = setup()
    force({ nextSeq: 4 })
    reset()
    const item = changes ? textItem(sessionId, changes) : toolItem(sessionId)
    observe({ type: 'item', item })
    expect(types()).toEqual(['agent.item_added'])
    expect(items()).toEqual([{ ...AgentItem.parse(item), seq: 4, createdAt: time() }])
    expect(session()).toMatchObject({ status: 'idle', nextSeq: 5, lastActivityAt: time() })
  })

  test('is added once and never replaces another item', () => {
    const { send, observe, sessionId, item, events, reset } = setup()
    send(1)
    observe({ type: 'item', item: textItem(sessionId) })
    reset()
    observe({ type: 'item', item: textItem(sessionId, { text: 'Again' }) })
    observe({ type: 'item', item: textItem(sessionId, { id: message(1) }) })
    expect(events).toEqual([])
    expect(item(1).text).toBe('Hello')
  })

  test.each(['ok', 'error', 'denied', 'cancelled'] as const)(
    'records a tool call that ends as %s once',
    (status) => {
      const { observe, sessionId, items, time, events, reset } = setup()
      observe({ type: 'item', item: toolItem(sessionId) })
      const completed = {
        type: 'tool_completed',
        itemId: itemId(2),
        status,
        output: 'out',
        truncated: true,
      } as const
      observe(completed)
      expect(items()).toEqual([
        expect.objectContaining({
          status,
          output: 'out',
          truncated: true,
          completedAt: time(),
          input: 'ls',
        }),
      ])
      reset()
      observe({ ...completed, output: 'late' })
      expect(events).toEqual([])
    },
  )

  test('does not complete what is not a running tool call of the session', () => {
    const { open, observe, sessionId, events, reset } = setup()
    const other = open()
    observe({ type: 'item', item: textItem(sessionId) })
    observe({ type: 'item', item: toolItem(other) }, other)
    reset()
    for (const n of [1, 2, 9])
      observe({
        type: 'tool_completed',
        itemId: itemId(n),
        status: 'ok',
        output: null,
        truncated: false,
      })
    expect(events).toEqual([])
  })
})

describe('what the provider is configured with', () => {
  test('is recorded when it is ready', () => {
    const { observe, session, types, reset } = setup()
    reset()
    observe(ready)
    expect(types()).toEqual(['agent.session_ready'])
    expect(session()).toMatchObject({ providerSessionId: 'provider-1', applied, status: 'idle' })
  })

  test('changes only the fields the provider reports', () => {
    const { observe, session } = setup()
    observe(ready)
    observe({ type: 'config_applied', applied: { model: 'sonnet', effort: undefined } })
    expect(session().applied).toEqual({ ...applied, model: 'sonnet' })
    observe({ type: 'config_applied', applied: { effort: null } })
    expect(session().applied).toEqual({ ...applied, model: 'sonnet', effort: null })
    expect(session().providerSessionId).toBe('provider-1')
  })

  test('is unknown where nothing was reported', () => {
    const { observe, session, events, reset } = setup()
    reset()
    observe({ type: 'config_applied', applied: {} })
    expect(events).toEqual([])
    observe({ type: 'config_applied', applied: { model: 'sonnet' } })
    expect(session().applied).toEqual({
      model: 'sonnet',
      effort: null,
      permissionMode: null,
      authSource: 'unknown',
      agentVersion: null,
    })
  })
})

test('never lets an old event move the sequence of a session back', () => {
  const { storage, sessionId, session, force } = setup()
  force({ nextSeq: 9 })
  const events = [
    ['agent.item_added', { sessionId, item: textItem(sessionId, { seq: 2 }) }],
    [
      'agent.turn_completed',
      {
        sessionId,
        turnId: uuid(1),
        itemId: itemId(3),
        seq: 3,
        outcome: 'success',
        durationMs: null,
        usage: null,
        totalCostUsd: null,
        error: null,
      },
    ],
  ] as const
  for (const [type, data] of events) {
    const row = { type, data, stream: 'agent:' + sessionId, version: 1 }
    const stored = { ...row, position: 1, commandId: uuid(1), occurredAt: 1 }
    storage.applyOps(projectAgentEvent(stored, storage))
    expect(session().nextSeq).toBe(9)
  }
})

test('takes only the start of the active turn', () => {
  const { storage, sessionId, session, send } = setup()
  send(1)
  const data = { sessionId, turnId: uuid(77) }
  const row = { type: 'agent.turn_started', data, stream: 'agent:' + sessionId, version: 1 }
  const stored = { ...row, position: 1, commandId: uuid(1), occurredAt: 1 }
  storage.applyOps(projectAgentEvent(stored, storage))
  expect(session()).toMatchObject({ status: 'starting', activeTurnStartedAt: null })
})

test('rebuilds the same sessions and items from the journal', () => {
  const test = setup()
  const { storage, journal, sessionId, observe, send, delivered, accepted, end, start } = test
  observe(ready)
  observe({ type: 'config_applied', applied: { model: 'sonnet' } })
  test.running()
  observe({ type: 'item', item: textItem(sessionId) })
  observe({ type: 'item', item: toolItem(sessionId) })
  observe({
    type: 'tool_completed',
    itemId: itemId(2),
    status: 'ok',
    output: 'a',
    truncated: false,
  })
  send(1, 'queue')
  send(2, 'queue')
  end({ usage, totalCostUsd: 0.5 })
  test.deliveryFailed(1)
  expect(test.session().queue).toEqual({ count: 1, paused: true })
  test.accept('agent.queue.resume', { sessionId })
  delivered(2)
  start()
  accepted(2)
  end()
  send(3)
  test.accept('agent.turn.interrupt', { sessionId })
  start()
  expect(test.session().activeTurnStartedAt).not.toBeNull()
  const types = journal.map((event) => event.type)
  expect(types).toContain('agent.queue_paused')
  expect(types.indexOf('agent.queue_resumed')).toBeGreaterThan(types.indexOf('agent.queue_paused'))

  // A replay happens later: the projection may take the time only from the events.
  vi.setSystemTime(new Date('2030-01-01T00:00:00Z'))
  try {
    const replayed = createMemoryStorage()
    for (const event of journal) replayed.applyOps(agentsModule.project(event, replayed))
    for (const collection of [AGENT_SESSIONS_COLLECTION, AGENT_ITEMS_COLLECTION])
      expect(replayed.list(collection)).toEqual(storage.list(collection))
  } finally {
    vi.useRealTimers()
  }
})
