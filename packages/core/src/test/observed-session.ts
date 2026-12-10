// A session of an in-memory core that the tests of provider observations drive.
import {
  AGENT_ITEMS_COLLECTION,
  AGENT_SESSIONS_COLLECTION,
  AgentItem,
  AgentSession,
  type Capabilities,
  type SendMode,
} from '@braskit/contracts'
import { agentsModule } from '../agents/module.ts'
import type { Observation } from '../agents/observe.ts'
import { createEventCore } from '../engine.ts'
import { createMemoryStorage } from '../memory-storage.ts'
import { projectsModule } from '../projects/index.ts'
import type { Actor, EffectRequest, StoredEvent } from '../types.ts'

export const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
export const capabilities: Capabilities = {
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
export const message = (n: number) => uuid(1000 + n)
export const itemId = (n: number) => uuid(2000 + n)
export const user: Actor = { kind: 'user', id: 'me' }
export const system: Actor = { kind: 'system', id: 'runtime' }

export type Completion = Omit<Extract<Observation, { type: 'turn_completed' }>, 'type' | 'turnId'>
export type ProviderItem = Extract<Observation, { type: 'item' }>['item']

export function setup() {
  let ids = 0
  let commands = 0
  const effects: EffectRequest[] = []
  const events: StoredEvent[] = []
  const journal: StoredEvent[] = []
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
  core.onCommit((batch) => {
    events.push(...batch.events)
    journal.push(...batch.events)
  })
  const run = (type: string, payload: unknown, actor: Actor = user) =>
    core.execute({ id: uuid(900_000 + ++commands), type, payload, actor })
  const accept = (type: string, payload: unknown, actor: Actor = user) => {
    const outcome = run(type, payload, actor)
    if (outcome.status !== 'accepted') throw Error(type + ': ' + outcome.code)
    return outcome.result
  }
  // The time of the latest command, as the projection writes it.
  const time = () => new Date(1000 + commands).toISOString()
  accept('project.add', { path: '/app', pathKey: '/app', name: 'App' })
  const open = () =>
    (
      accept('agent.session.create', {
        projectId: storage.list('projects')[0]!.id,
        provider: 'claude',
        capabilities,
        title: null,
        model: null,
        effort: null,
        permissionMode: 'default',
      }) as { sessionId: string }
    ).sessionId
  const sessionId = open()
  const session = (id = sessionId) => AgentSession.parse(storage.get(AGENT_SESSIONS_COLLECTION, id))
  const force = (changes: Partial<AgentSession>) =>
    storage.applyOps([
      {
        op: 'upsert',
        collection: AGENT_SESSIONS_COLLECTION,
        entity: { ...session(), ...changes },
      },
    ])
  const send = (n: number, mode: SendMode = 'turn', target = sessionId) =>
    accept('agent.message.send', {
      sessionId: target,
      messageId: message(n),
      text: 'Hello',
      mode,
    })
  const observe = (observation: Observation, target = sessionId) =>
    run('agent.observe', { sessionId: target, observation }, system)
  const item = (n: number) => {
    const found = AgentItem.parse(storage.get(AGENT_ITEMS_COLLECTION, message(n)))
    if (found.kind !== 'user_message') throw Error('Not a user message')
    return found
  }
  const items = () =>
    storage
      .list(AGENT_ITEMS_COLLECTION)
      .map((row) => AgentItem.parse(row))
      .sort((a, b) => a.seq - b.seq)
  const turnEnds = () => items().filter((x) => x.kind === 'turn_end')
  const reset = () => {
    events.length = 0
    effects.length = 0
  }
  const types = () => events.map((event) => event.type)
  const activeTurn = () => session().activeTurnId!
  const completion = (changes: Partial<Completion> = {}): Observation => ({
    type: 'turn_completed',
    turnId: activeTurn(),
    outcome: 'success',
    durationMs: 10,
    usage: null,
    totalCostUsd: null,
    error: null,
    ...changes,
  })
  const end = (changes: Partial<Completion> = {}) => observe(completion(changes))
  const start = () => observe({ type: 'turn_started', turnId: activeTurn() })
  const delivered = (n: number) => observe({ type: 'delivered', messageId: message(n) })
  const accepted = (...numbers: number[]) =>
    observe({ type: 'accepted', messageIds: numbers.map(message) })
  const deliveryFailed = (n: number, reason = 'broken pipe') =>
    observe({ type: 'delivery_failed', messageId: message(n), reason })
  // A turn the provider works on, started by message `n`.
  const running = (n = 0) => {
    send(n)
    delivered(n)
    start()
    accepted(n)
    reset()
    return activeTurn()
  }
  reset()
  return {
    storage,
    journal,
    events,
    effects,
    sessionId,
    open,
    run,
    accept,
    time,
    session,
    force,
    send,
    observe,
    item,
    items,
    turnEnds,
    reset,
    types,
    activeTurn,
    completion,
    end,
    start,
    delivered,
    accepted,
    deliveryFailed,
    running,
  }
}

export const textItem = (sessionId: string, changes: Partial<ProviderItem> = {}) =>
  ({
    id: itemId(1),
    sessionId,
    turnId: null,
    seq: 99,
    createdAt: new Date(5).toISOString(),
    parentToolCallItemId: null,
    kind: 'assistant_text',
    text: 'Done',
    ...changes,
  }) as ProviderItem
export const toolItem = (sessionId: string, n = 2) =>
  ({
    id: itemId(n),
    sessionId,
    turnId: null,
    seq: 0,
    createdAt: new Date(5).toISOString(),
    parentToolCallItemId: null,
    kind: 'tool_call',
    name: 'Bash',
    title: null,
    input: 'ls',
    status: 'running',
    output: null,
    truncated: false,
    completedAt: null,
  }) satisfies ProviderItem
export const applied = {
  model: 'opus',
  effort: 'high',
  permissionMode: 'default',
  authSource: 'api_key',
  agentVersion: '2.1.337',
} as const
export const ready: Observation = { type: 'ready', providerSessionId: 'provider-1', applied }
export const usage = { inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 4 }
