import { expect, test, vi } from 'vitest'
import {
  AGENT_ITEMS_COLLECTION,
  AGENT_SESSIONS_COLLECTION,
  AgentSession,
  type Capabilities,
  type CollectionOp,
} from '@braskit/contracts'
import {
  AGENT_COMMANDS,
  AGENT_EFFECTS,
  REVIEW_BATCH_COMMAND,
  agentsModule,
  createEventCore,
  createMemoryStorage,
  projectsModule,
  type CreateSessionPayload,
  type EffectRequest,
  type StoredEvent,
} from '../index.ts'

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const capabilities: Capabilities = {
  transcript: 'structured',
  resume: true,
  fork: false,
  rollback: false,
  steer: 'immediate',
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

function setup() {
  let ids = 0
  let commands = 0
  const effects: EffectRequest[] = []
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
    modules: [projectsModule, agentsModule],
    clock: { now: () => 1000 + commands },
    newId: () => uuid(++ids),
  })
  const run = (commandId: number, type: string, payload: unknown) => {
    commands++
    return core.execute({
      id: uuid(commandId),
      type,
      payload,
      actor: { kind: 'user', id: 'me' },
    })
  }
  run(900, 'project.add', { path: '/app', pathKey: '/app', name: 'App' })
  const payload: CreateSessionPayload = {
    projectId: storage.list('projects')[0]!.id,
    provider: 'claude',
    capabilities,
    title: null,
    model: null,
    effort: null,
    permissionMode: 'default',
  }
  const agentEffects = () => effects.filter((effect) => effect.type.startsWith('agent.'))
  return { storage, core, run, payload, agentEffects }
}

test('registers the commands of agent sessions', () => {
  const { recover, ...externalAndObservationCommands } = AGENT_COMMANDS
  expect(Object.keys(agentsModule.commands).sort()).toEqual(
    [...Object.values(externalAndObservationCommands), REVIEW_BATCH_COMMAND].sort(),
  )
  expect(agentsModule.commands[recover]).toBeUndefined()
})

test('does a repeated command once', () => {
  const { storage, core, run, payload, agentEffects } = setup()
  const create = () => run(901, AGENT_COMMANDS.create, payload)
  const first = create()
  expect(create()).toEqual({ ...first, duplicate: true })
  expect(storage.list(AGENT_SESSIONS_COLLECTION)).toHaveLength(1)

  const sessionId = storage.list(AGENT_SESSIONS_COLLECTION)[0]!.id
  const send = () =>
    run(902, AGENT_COMMANDS.send, {
      sessionId,
      messageId: uuid(950),
      text: 'Hello',
      mode: 'turn',
    })
  const sent = send()
  const position = core.position()
  expect(sent).toMatchObject({ status: 'accepted', result: { delivery: 'sending' } })
  expect(send()).toEqual({ ...sent, duplicate: true })
  expect(core.position()).toBe(position)
  expect(storage.list(AGENT_ITEMS_COLLECTION)).toHaveLength(1)
  expect(AgentSession.parse(storage.get(AGENT_SESSIONS_COLLECTION, sessionId)).nextSeq).toBe(1)
  expect(agentEffects().map((effect) => effect.type)).toEqual([AGENT_EFFECTS.deliver])
})

test('rebuilds the same sessions and messages from the journal', () => {
  const { storage, core, run, payload } = setup()
  // The journal, with the states T7 cannot reach by itself set at their place in it.
  const journal: Array<{ event: StoredEvent } | { forced: CollectionOp }> = []
  core.onCommit((batch) => journal.push(...batch.events.map((event) => ({ event }))))
  let commandId = 2000
  const accept = (type: string, input: unknown) => {
    const outcome = run(++commandId, type, input)
    if (outcome.status !== 'accepted') throw Error(type + ': ' + outcome.code)
    return outcome.result as { sessionId: string }
  }
  const sessions = () => storage.list(AGENT_SESSIONS_COLLECTION).map((x) => AgentSession.parse(x))
  const force = (sessionId: string, changes: Partial<AgentSession>) => {
    const session = sessions().find((x) => x.id === sessionId)!
    const forced: CollectionOp = {
      op: 'upsert',
      collection: AGENT_SESSIONS_COLLECTION,
      entity: { ...session, ...changes },
    }
    storage.applyOps([forced])
    journal.push({ forced })
  }

  const { sessionId } = accept(AGENT_COMMANDS.create, payload)
  const other = accept(AGENT_COMMANDS.create, payload).sessionId
  const send = (n: number, mode: string, target = sessionId) =>
    accept(AGENT_COMMANDS.send, { sessionId: target, messageId: uuid(3000 + n), text: 'Hi', mode })
  accept(AGENT_COMMANDS.configure, { sessionId, model: 'opus' })
  accept(AGENT_COMMANDS.rename, { sessionId, title: 'Name' })
  send(1, 'turn')
  send(2, 'steer')
  send(3, 'break')
  force(sessionId, { status: 'running' })
  send(4, 'steer')
  send(5, 'queue')
  send(6, 'break')
  send(7, 'turn')
  accept(AGENT_COMMANDS.cancel, { sessionId, messageId: uuid(3005) })
  const { queue } = sessions().find((x) => x.id === sessionId)!
  force(sessionId, { status: 'idle', activeTurnId: null, queue: { ...queue, paused: true } })
  accept(AGENT_COMMANDS.resumeQueue, { sessionId })
  send(8, 'turn', other)
  accept(AGENT_COMMANDS.remove, { sessionId: other })

  const events = journal.flatMap((entry) => ('event' in entry ? [entry.event] : []))
  const submitted = events.filter((event) => event.type === 'agent.message_submitted')
  expect(submitted).toHaveLength(8)
  for (const event of submitted)
    expect((event.data as { item: { createdAt: string } }).item.createdAt).toBe(
      new Date(event.occurredAt).toISOString(),
    )

  // A replay happens later: the projection may take the time only from the events.
  vi.setSystemTime(new Date('2030-01-01T00:00:00Z'))
  try {
    const replayed = createMemoryStorage()
    for (const entry of journal)
      replayed.applyOps(
        'forced' in entry ? [entry.forced] : agentsModule.project(entry.event, replayed),
      )
    for (const collection of [AGENT_SESSIONS_COLLECTION, AGENT_ITEMS_COLLECTION])
      expect(replayed.list(collection)).toEqual(storage.list(collection))
    expect(replayed.list(AGENT_SESSIONS_COLLECTION)).toHaveLength(1)
    expect(replayed.list(AGENT_ITEMS_COLLECTION)).toHaveLength(7)
  } finally {
    vi.useRealTimers()
  }
})
