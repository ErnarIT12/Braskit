import { describe, expect, test } from 'vitest'
import {
  AGENT_ITEMS_COLLECTION,
  AGENT_SESSIONS_COLLECTION,
  AgentEvents,
  AgentItem,
  AgentSession,
  type AgentSessionStatus,
  type Capabilities,
  type MessageDelivery,
  type SendMode,
} from '@braskit/contracts'
import { createEventCore } from '../engine.ts'
import { createMemoryStorage } from '../memory-storage.ts'
import { projectsModule } from '../projects/index.ts'
import type { EffectRequest } from '../types.ts'
import { projectAgentEvent } from './project.ts'
import { nextQueued, queueCommands } from './queue.ts'
import { sessionCommands } from './sessions.ts'

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const capabilities: Capabilities = {
  transcript: 'structured',
  resume: true,
  fork: false,
  rollback: false,
  steer: 'between_tools',
  interrupt: true,
  approvals: true,
  questions: true,
  planMode: true,
  images: false,
  subagents: true,
  usage: 'cost',
  rateLimitSignals: true,
  modelSwitch: true,
  effortSwitch: true,
  permissionModes: [{ id: 'default', risk: 'supervised' }],
}
const activeTurn = uuid(500)
const message = (n: number) => uuid(1000 + n)

function setup(options: { capabilities?: Partial<Capabilities>; title?: string | null } = {}) {
  let ids = 0
  let commands = 0
  const effects: EffectRequest[] = []
  const events: Array<{ type: string; data: unknown }> = []
  const memory = createMemoryStorage()
  const storage: typeof memory = {
    ...memory,
    enqueueEffects(added, meta) {
      effects.push(...added)
      memory.enqueueEffects(added, meta)
    },
  }
  const core = createEventCore({
    storage,
    modules: [
      projectsModule,
      {
        name: 'agents',
        events: AgentEvents,
        commands: { ...sessionCommands, ...queueCommands },
        project: projectAgentEvent,
      },
    ],
    clock: { now: () => 1000 + commands },
    newId: () => uuid(++ids),
  })
  core.onCommit((batch) => events.push(...batch.events))
  const run = (type: string, payload: unknown) =>
    core.execute({
      id: uuid(900_000 + ++commands),
      type,
      payload,
      actor: { kind: 'user', id: 'me' },
    })
  run('project.add', { path: '/app', pathKey: '/app', name: 'App' })
  const open = () => {
    const outcome = run('agent.session.create', {
      projectId: storage.list('projects')[0]!.id,
      provider: 'claude',
      capabilities: { ...capabilities, ...options.capabilities },
      title: options.title ?? null,
      model: null,
      effort: null,
      permissionMode: 'default',
    })
    if (outcome.status !== 'accepted') throw Error('Not created: ' + outcome.code)
    return (outcome.result as { sessionId: string }).sessionId
  }
  const sessionId = open()
  const session = (id = sessionId) => AgentSession.parse(storage.get(AGENT_SESSIONS_COLLECTION, id))
  const force = (changes: Partial<AgentSession>, id = sessionId) =>
    storage.applyOps([
      {
        op: 'upsert',
        collection: AGENT_SESSIONS_COLLECTION,
        entity: { ...session(id), ...changes },
      },
    ])
  const busy = (status: AgentSessionStatus = 'running') =>
    force({ status, activeTurnId: activeTurn })
  const send = (n: number, mode: SendMode, text = 'Hello', target = sessionId) =>
    run('agent.message.send', { sessionId: target, messageId: message(n), text, mode })
  const item = (n: number) => {
    const found = AgentItem.parse(storage.get(AGENT_ITEMS_COLLECTION, message(n)))
    if (found.kind !== 'user_message') throw Error('Not a user message')
    return found
  }
  const reset = () => {
    events.length = 0
    effects.length = 0
  }
  reset()
  return { storage, run, open, sessionId, session, force, busy, send, item, reset, events, effects }
}

const submitted = 'agent.message_submitted'
type Case = {
  statuses: AgentSessionStatus[]
  mode: SendMode
  recorded: SendMode
  delivery: MessageDelivery
  reason: string | null
  turn: 'new' | 'active' | 'none'
  order: number | null
  events: string[]
  effect: 'turn' | 'steer' | 'interrupt' | null
  status: AgentSessionStatus | 'unchanged'
}
const idle: AgentSessionStatus[] = ['idle', 'error']
const live: AgentSessionStatus[] = ['running', 'awaiting_human', 'stalled']
const changing: AgentSessionStatus[] = ['starting', 'interrupting']
const startsTurn = (mode: SendMode): Case => ({
  statuses: idle,
  mode,
  recorded: 'turn',
  delivery: 'sending',
  reason: null,
  turn: 'new',
  order: null,
  events: [submitted],
  effect: 'turn',
  status: 'starting',
})
const waits = (
  statuses: AgentSessionStatus[],
  mode: SendMode,
  reason: string | null = null,
): Case => ({
  statuses,
  mode,
  recorded: 'queue',
  delivery: 'queued',
  reason,
  turn: 'none',
  order: 7,
  events: [submitted],
  effect: null,
  status: 'unchanged',
})
const cases: Case[] = [
  startsTurn('turn'),
  startsTurn('steer'),
  startsTurn('queue'),
  startsTurn('break'),
  waits(live, 'turn'),
  waits(live, 'queue'),
  {
    statuses: live,
    mode: 'steer',
    recorded: 'steer',
    delivery: 'sending',
    reason: null,
    turn: 'active',
    order: null,
    events: [submitted],
    effect: 'steer',
    status: 'unchanged',
  },
  {
    statuses: live,
    mode: 'break',
    recorded: 'break',
    delivery: 'queued',
    reason: null,
    turn: 'none',
    order: -1,
    events: [submitted, 'agent.interrupt_requested'],
    effect: 'interrupt',
    status: 'interrupting',
  },
  waits(changing, 'turn', 'session_busy'),
  waits(changing, 'steer', 'session_busy'),
  waits(changing, 'queue'),
  { ...waits(changing, 'break'), recorded: 'break', order: -1 },
]
const table = cases.flatMap((row) => row.statuses.map((status) => ({ ...row, from: status })))

test('the table covers every status with every mode once', () => {
  const pairs = new Set(table.map((row) => row.from + ' ' + row.mode))
  expect([table.length, pairs.size]).toEqual([7 * 4, 7 * 4])
})

describe('a message sent to a session', () => {
  test.each(table)('$mode in $from is $delivery', (row) => {
    const { force, send, session, sessionId, item, events, effects } = setup()
    const turnId = idle.includes(row.from) ? null : activeTurn
    force({ status: row.from, activeTurnId: turnId, nextSeq: 7 })
    expect(send(1, row.mode)).toMatchObject({
      status: 'accepted',
      result: { messageId: message(1), delivery: row.delivery },
    })
    const stored = item(1)
    const turn = row.turn === 'new' ? stored.turnId : row.turn === 'active' ? activeTurn : null
    if (row.turn === 'new') expect(stored.turnId).toMatch(/^0{8}-/)
    expect(stored).toEqual({
      id: message(1),
      messageId: message(1),
      sessionId,
      turnId: turn,
      seq: 7,
      createdAt: new Date(1003).toISOString(),
      parentToolCallItemId: null,
      kind: 'user_message',
      text: 'Hello',
      mode: row.recorded,
      delivery: row.delivery,
      deliveryReason: row.reason,
      queueOrder: row.order,
    })
    expect(events.map((e) => e.type)).toEqual(row.events)
    const lane = 'agent:' + sessionId
    expect(effects).toEqual(
      row.effect === null
        ? []
        : row.effect === 'interrupt'
          ? [{ type: 'agent.interrupt', lane, payload: { sessionId, turnId: activeTurn } }]
          : [
              {
                type: 'agent.deliver',
                lane,
                payload: { sessionId, messageId: message(1), turnId: turn, delivery: row.effect },
              },
            ],
    )
    expect(session()).toMatchObject({
      status: row.status === 'unchanged' ? row.from : row.status,
      activeTurnId: row.turn === 'new' ? turn : turnId,
      queue: { count: row.delivery === 'queued' ? 1 : 0, paused: false },
      nextSeq: 8,
      updatedAt: new Date(1003).toISOString(),
      lastActivityAt: new Date(1003).toISOString(),
    })
  })
})

const busyStatuses = [...live, ...changing]
// Modes that need an ability of the provider.
const abilities: Array<{ mode: SendMode; lacking: Partial<Capabilities> }> = [
  { mode: 'steer', lacking: { steer: null } },
  { mode: 'break', lacking: { interrupt: false } },
]
const limited = (statuses: AgentSessionStatus[]) =>
  abilities.flatMap((ability) => statuses.map((from) => ({ ...ability, from })))

describe('a provider that lacks an ability', () => {
  test.each(limited(busyStatuses))('refuses $mode in $from', ({ mode, lacking, from }) => {
    const { busy, send, session, storage, events, effects } = setup({ capabilities: lacking })
    busy(from)
    expect(send(1, mode)).toMatchObject({ status: 'rejected', code: 'mode_unsupported' })
    expect(session()).toMatchObject({ status: from, queue: { count: 0 }, nextSeq: 0 })
    expect(storage.list(AGENT_ITEMS_COLLECTION)).toEqual([])
    expect([events, effects]).toEqual([[], []])
  })
  test.each(limited(idle))('starts a turn for $mode in $from', ({ mode, lacking, from }) => {
    const { force, send, item, effects } = setup({ capabilities: lacking })
    force({ status: from })
    expect(send(1, mode)).toMatchObject({ result: { delivery: 'sending' } })
    expect(item(1).mode).toBe('turn')
    expect(effects.map((e) => e.type)).toEqual(['agent.deliver'])
  })
})

test.each(busyStatuses)('refuses to interrupt a %s session that cannot be interrupted', (from) => {
  const { busy, run, sessionId, session, events, effects } = setup({
    capabilities: { interrupt: false },
  })
  busy(from)
  expect(run('agent.turn.interrupt', { sessionId })).toMatchObject({ code: 'mode_unsupported' })
  expect(session().status).toBe(from)
  expect([events, effects]).toEqual([[], []])
})

test('refuses a message id that is already taken, in any session', () => {
  const { open, send, session, storage, events, effects, reset } = setup()
  const other = open()
  send(1, 'turn')
  reset()
  expect(send(1, 'queue', 'Again')).toMatchObject({ code: 'message_exists' })
  expect(send(1, 'turn', 'Again', other)).toMatchObject({ code: 'message_exists' })
  expect([events, effects]).toEqual([[], []])
  expect(storage.list(AGENT_ITEMS_COLLECTION)).toHaveLength(1)
  expect(session(other).status).toBe('idle')
})

test.each(['send', 'cancel', 'interrupt', 'resume'])(
  'refuses to %s for an unknown session',
  (name) => {
    const { run, events } = setup()
    const sessionId = uuid(5)
    const messageId = message(1)
    const [type, payload] = {
      send: ['agent.message.send', { sessionId, messageId, text: 'x', mode: 'turn' }],
      cancel: ['agent.message.cancel', { sessionId, messageId }],
      interrupt: ['agent.turn.interrupt', { sessionId }],
      resume: ['agent.queue.resume', { sessionId }],
    }[name]!
    expect(run(type as string, payload)).toMatchObject({ code: 'session_not_found' })
    expect(events).toEqual([])
  },
)

test('keeps the queue in order and puts a break message first', () => {
  const { busy, send, session, item, storage, sessionId } = setup()
  busy()
  send(1, 'queue')
  send(2, 'queue')
  expect([item(1).queueOrder, item(2).queueOrder]).toEqual([0, 1])
  expect(nextQueued(storage, sessionId)?.messageId).toBe(message(1))
  send(3, 'break')
  expect(item(3).queueOrder).toBe(-1)
  expect(nextQueued(storage, sessionId)?.messageId).toBe(message(3))
  // The latest interruption is the most urgent, also while the first one is in progress.
  send(4, 'break')
  expect(item(4).queueOrder).toBe(-2)
  expect(nextQueued(storage, sessionId)?.messageId).toBe(message(4))
  expect(session().queue.count).toBe(4)
  expect(session().nextSeq).toBe(4)
  expect([1, 2, 3, 4].map((n) => item(n).seq)).toEqual([0, 1, 2, 3])
})

test('puts a break message before a queue that starts late in the transcript', () => {
  const { busy, force, send, item } = setup()
  busy()
  force({ nextSeq: 5 })
  send(1, 'queue')
  send(2, 'break')
  expect([item(1).queueOrder, item(2).queueOrder]).toEqual([5, 4])
})

test('picks the lowest queue order among the queued messages of a session', () => {
  const { open, busy, send, run, storage, sessionId, force } = setup()
  const other = open()
  busy()
  force({ status: 'running', activeTurnId: uuid(501) }, other)
  expect(nextQueued(storage, sessionId)).toBeNull()
  send(1, 'queue')
  send(2, 'queue')
  send(3, 'break')
  send(4, 'break', 'x', other)
  run('agent.message.cancel', { sessionId, messageId: message(3) })
  expect(nextQueued(storage, sessionId)?.messageId).toBe(message(1))
  expect(nextQueued(storage, other)?.messageId).toBe(message(4))
})

describe('the preview of a session', () => {
  const first = '\u041f\u0440\u0438\u0432\u0435\u0442'
  test('is the start of the first message on one line', () => {
    const { send, session } = setup()
    send(1, 'turn', `  ${first},\r\n\r\n  world\u2028!  `)
    expect(session().preview).toBe(`${first}, world !`)
    send(2, 'queue', 'Second')
    expect(session().preview).toBe(`${first}, world !`)
  })
  test('holds 120 characters and does not split a surrogate pair', () => {
    const long = setup()
    long.send(1, 'turn', first.repeat(40))
    expect(long.session().preview).toBe(first.repeat(20))
    const emoji = setup()
    emoji.send(1, 'turn', 'x'.repeat(119) + '\u{1f600}')
    expect(emoji.session().preview).toBe('x'.repeat(119))
  })
  test('does not end with a space', () => {
    const { send, session } = setup()
    send(1, 'turn', 'x'.repeat(119) + ' hello')
    expect(session().preview).toBe('x'.repeat(119))
  })
  test('is empty while the session has a title', () => {
    const { send, session } = setup({ title: 'Named' })
    send(1, 'turn')
    expect(session().preview).toBeNull()
  })
})

describe('cancelling a message', () => {
  test('cancels a queued message once', () => {
    const { busy, send, run, sessionId, session, item, events, effects, reset } = setup()
    busy()
    send(1, 'queue')
    send(2, 'queue')
    reset()
    const cancel = () => run('agent.message.cancel', { sessionId, messageId: message(1) })
    expect(cancel()).toMatchObject({ status: 'accepted' })
    expect(events).toEqual([
      expect.objectContaining({
        type: 'agent.message_delivery',
        data: { sessionId, messageId: message(1), delivery: 'cancelled', reason: null },
      }),
    ])
    expect(item(1)).toMatchObject({ delivery: 'cancelled', turnId: null })
    expect(session()).toMatchObject({
      status: 'running',
      activeTurnId: activeTurn,
      queue: { count: 1, paused: false },
      lastActivityAt: new Date(1005).toISOString(),
    })
    expect(cancel()).toMatchObject({ code: 'message_not_queued' })
    expect(session().queue.count).toBe(1)
    expect(effects).toEqual([])
  })
  test('refuses a message that is on its way, unknown or from another session', () => {
    const { open, busy, send, run, sessionId, events, reset } = setup()
    const other = open()
    send(1, 'turn')
    busy()
    send(2, 'queue')
    reset()
    for (const [target, messageId] of [
      [sessionId, message(1)],
      [sessionId, message(9)],
      [other, message(2)],
    ])
      expect(run('agent.message.cancel', { sessionId: target, messageId })).toMatchObject({
        code: 'message_not_queued',
      })
    expect(events).toEqual([])
  })
})

describe('interrupting a turn', () => {
  test.each(['starting', 'running', 'awaiting_human', 'stalled'] as const)(
    'interrupts a session that is %s',
    (status) => {
      const { busy, run, sessionId, session, events, effects } = setup()
      busy(status)
      expect(run('agent.turn.interrupt', { sessionId })).toMatchObject({ status: 'accepted' })
      expect(events).toEqual([
        expect.objectContaining({
          type: 'agent.interrupt_requested',
          data: { sessionId, turnId: activeTurn },
        }),
      ])
      expect(effects).toEqual([
        {
          type: 'agent.interrupt',
          lane: 'agent:' + sessionId,
          payload: { sessionId, turnId: activeTurn },
        },
      ])
      expect(session()).toMatchObject({ status: 'interrupting', activeTurnId: activeTurn })
    },
  )
  test('does not interrupt twice', () => {
    const { busy, run, sessionId, events, effects } = setup()
    busy('interrupting')
    expect(run('agent.turn.interrupt', { sessionId })).toMatchObject({ status: 'accepted' })
    expect([events, effects]).toEqual([[], []])
  })
  test.each(idle)('has nothing to interrupt in a session that is %s', (status) => {
    const { force, run, sessionId, events } = setup()
    force({ status })
    expect(run('agent.turn.interrupt', { sessionId })).toMatchObject({ code: 'not_running' })
    expect(events).toEqual([])
  })
})

describe('resuming the queue', () => {
  function paused() {
    const test = setup()
    test.busy()
    test.send(1, 'queue')
    test.send(2, 'queue')
    test.send(3, 'break')
    test.force({
      status: 'idle',
      activeTurnId: null,
      queue: { count: 3, paused: true },
    })
    test.reset()
    return test
  }
  const resume = (test: ReturnType<typeof setup>) =>
    test.run('agent.queue.resume', { sessionId: test.sessionId })

  test('is refused while the queue runs', () => {
    const test = setup()
    expect(resume(test)).toMatchObject({ code: 'queue_not_paused' })
    expect(test.events).toEqual([])
  })
  test.each(idle)('delivers the next message of a session that is %s in a new turn', (status) => {
    const test = paused()
    test.force({ status })
    const { sessionId, session, item, events, effects } = test
    expect(resume(test)).toMatchObject({ status: 'accepted' })
    const turnId = item(3).turnId
    expect(turnId).not.toBe(activeTurn)
    expect(item(3)).toMatchObject({ delivery: 'sending', mode: 'break', deliveryReason: null })
    expect(events.map((e) => [e.type, e.data])).toEqual([
      ['agent.queue_resumed', { sessionId }],
      [
        'agent.message_delivery',
        { sessionId, messageId: message(3), delivery: 'sending', reason: null, turnId },
      ],
    ])
    expect(effects).toEqual([
      {
        type: 'agent.deliver',
        lane: 'agent:' + sessionId,
        payload: { sessionId, messageId: message(3), turnId, delivery: 'turn' },
      },
    ])
    expect(session()).toMatchObject({
      status: 'starting',
      activeTurnId: turnId,
      queue: { count: 2, paused: false },
    })
    expect(item(1).delivery).toBe('queued')
  })
  test('only resumes while a turn is running', () => {
    const test = paused()
    test.busy()
    expect(resume(test)).toMatchObject({ status: 'accepted' })
    expect(test.events.map((e) => e.type)).toEqual(['agent.queue_resumed'])
    expect(test.effects).toEqual([])
    expect(test.session().queue).toEqual({ count: 3, paused: false })
  })
  test('only resumes an empty queue', () => {
    const test = setup()
    test.force({ queue: { count: 0, paused: true } })
    expect(resume(test)).toMatchObject({ status: 'accepted' })
    expect(test.events.map((e) => e.type)).toEqual(['agent.queue_resumed'])
    expect(test.session()).toMatchObject({ status: 'idle', queue: { paused: false } })
  })
  test('is not needed to send a new message, and sending does not resume it', () => {
    const test = paused()
    expect(test.send(4, 'queue')).toMatchObject({ result: { delivery: 'sending' } })
    expect(test.effects).toHaveLength(1)
    expect(test.session()).toMatchObject({
      status: 'starting',
      queue: { count: 3, paused: true },
    })
  })
})
