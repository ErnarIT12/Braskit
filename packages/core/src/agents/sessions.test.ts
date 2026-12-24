import { expect, test } from 'vitest'
import {
  AGENT_ITEMS_COLLECTION,
  AGENT_REQUESTS_COLLECTION,
  AGENT_SESSIONS_COLLECTION,
  AgentEvents,
  AgentSession,
  type Capabilities,
} from '@braskit/contracts'
import { createEventCore } from '../engine.ts'
import { createMemoryStorage } from '../memory-storage.ts'
import { projectsModule } from '../projects/index.ts'
import type { EffectRequest } from '../types.ts'
import { projectAgentEvent } from './project.ts'
import { sessionCommands, type CreateSessionPayload } from './sessions.ts'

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
  permissionModes: [
    { id: 'default', risk: 'supervised' },
    { id: 'plan', risk: 'plan' },
  ],
}

function setup(options: { capabilities?: Partial<Capabilities> } = {}) {
  let ids = 0
  let commands = 0
  const effects: EffectRequest[] = []
  const events: Array<{ type: string; stream: string; data: unknown }> = []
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
        commands: sessionCommands,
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
  run('project.add', { path: 'C:\\work\\app', pathKey: 'c:/work/app', name: 'App' })
  const projectId = storage.list('projects')[0]!.id
  const payload: CreateSessionPayload = {
    projectId,
    provider: 'claude',
    capabilities: { ...capabilities, ...options.capabilities },
    title: null,
    model: 'sonnet',
    effort: 'high',
    permissionMode: 'default',
  }
  const create = (changes: Partial<CreateSessionPayload> = {}) => {
    const outcome = run('agent.session.create', { ...payload, ...changes })
    if (outcome.status !== 'accepted') throw Error('Not created: ' + outcome.code)
    events.length = 0
    return (outcome.result as { sessionId: string }).sessionId
  }
  const session = (id: string) => AgentSession.parse(storage.get(AGENT_SESSIONS_COLLECTION, id))
  const force = (id: string, changes: Partial<AgentSession>) =>
    storage.applyOps([
      {
        op: 'upsert',
        collection: AGENT_SESSIONS_COLLECTION,
        entity: { ...session(id), ...changes },
      },
    ])
  events.length = 0
  return { storage, run, create, session, force, effects, events, projectId, payload }
}
const time = (command: number) => new Date(1000 + command).toISOString()

test('creates an idle session in the directory of its project', () => {
  const { create, session, run, payload, events, effects, projectId } = setup()
  const outcome = run('agent.session.create', payload)
  expect(outcome).toMatchObject({ status: 'accepted', result: { sessionId: uuid(2) } })
  expect(session(uuid(2))).toEqual({
    id: uuid(2),
    projectId,
    title: null,
    preview: null,
    provider: 'claude',
    accountId: null,
    cwd: 'C:\\work\\app',
    capabilities,
    requested: { model: 'sonnet', effort: 'high', permissionMode: 'default' },
    applied: null,
    providerSessionId: null,
    status: 'idle',
    activeTurnId: null,
    activeTurnStartedAt: null,
    stalled: null,
    queue: { count: 0, paused: false },
    pendingRequests: 0,
    nextSeq: 0,
    usage: {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: null,
      turns: 0,
    },
    lastError: null,
    createdAt: time(2),
    updatedAt: time(2),
    lastActivityAt: time(2),
  })
  expect(events.map((e) => [e.type, e.stream])).toEqual([
    ['agent.session_created', 'agent:' + uuid(2)],
  ])
  expect(effects.filter((e) => e.type.startsWith('agent.'))).toEqual([])
  expect(session(create({ title: '  Named  ' })).title).toBe('Named')
})

test.each([
  ['an unknown project', { projectId: uuid(777) }, 'project_not_found'],
  ['a mode the provider lacks', { permissionMode: 'acceptEdits' }, 'mode_unsupported'],
])('refuses to create a session with %s', (_name, changes, code) => {
  const { storage, run, payload, events } = setup()
  expect(run('agent.session.create', { ...payload, ...changes })).toMatchObject({
    status: 'rejected',
    code,
  })
  expect(storage.list(AGENT_SESSIONS_COLLECTION)).toEqual([])
  expect(events).toEqual([])
})

test('refuses a field the create command does not know', () => {
  const { storage, run, payload, events } = setup()
  expect(run('agent.session.create', { ...payload, cwd: 'C:\\elsewhere' })).toMatchObject({
    status: 'rejected',
    code: 'invalid_payload',
  })
  expect(storage.list(AGENT_SESSIONS_COLLECTION)).toEqual([])
  expect(events).toEqual([])
})

test.each([
  'agent.session.rename',
  'agent.session.delete',
  'agent.session.stop',
  'agent.session.configure',
])('refuses %s for an unknown session', (type) => {
  const { run, events, effects } = setup()
  const payload =
    type === 'agent.session.rename' ? { sessionId: uuid(5), title: 'X' } : { sessionId: uuid(5) }
  expect(run(type, payload)).toMatchObject({ code: 'session_not_found' })
  expect(events).toEqual([])
  expect(effects.filter((e) => e.type.startsWith('agent.'))).toEqual([])
})

test('renames a session and moves its times', () => {
  const { create, session, run, events } = setup()
  const sessionId = create()
  run('agent.session.rename', { sessionId, title: 'Name' })
  expect(session(sessionId)).toMatchObject({
    title: 'Name',
    createdAt: time(2),
    updatedAt: time(3),
    lastActivityAt: time(3),
  })
  run('agent.session.rename', { sessionId, title: 'Name' })
  expect(events.map((e) => e.type)).toEqual(['agent.session_renamed'])
  run('agent.session.rename', { sessionId, title: null })
  expect(session(sessionId).title).toBeNull()
})

test('records the whole requested configuration and passes only the changes on', () => {
  const { create, session, run, events, effects } = setup()
  const sessionId = create()
  expect(run('agent.session.configure', { sessionId, permissionMode: 'plan' })).toMatchObject({
    status: 'accepted',
  })
  const requested = { model: 'sonnet', effort: 'high', permissionMode: 'plan' }
  expect(events).toEqual([
    expect.objectContaining({
      type: 'agent.session_configured',
      data: { sessionId, requested },
    }),
  ])
  expect(effects.at(-1)).toEqual({
    type: 'agent.configure',
    lane: 'agent:' + sessionId,
    payload: { sessionId, permissionMode: 'plan' },
  })
  expect(session(sessionId)).toMatchObject({ requested, updatedAt: time(3) })
  // Null asks for the default of the provider, a missing field keeps what was asked before.
  run('agent.session.configure', { sessionId, model: null })
  expect(session(sessionId).requested).toEqual({
    model: null,
    effort: 'high',
    permissionMode: 'plan',
  })
  expect(effects.at(-1)?.payload).toEqual({ sessionId, model: null })
})

test('does nothing when a configure command names no setting', () => {
  const { create, session, force, run, events, effects } = setup()
  const sessionId = create()
  const before = session(sessionId)
  const queued = effects.length
  expect(run('agent.session.configure', { sessionId })).toMatchObject({ status: 'accepted' })
  expect(events).toEqual([])
  expect(effects).toHaveLength(queued)
  expect(session(sessionId)).toEqual(before)
  // A value that is given again is applied again: the provider may not have it.
  run('agent.session.configure', { sessionId, model: 'sonnet' })
  expect(events.map((e) => e.type)).toEqual(['agent.session_configured'])
  expect(effects.at(-1)).toMatchObject({
    type: 'agent.configure',
    payload: { sessionId, model: 'sonnet' },
  })
  force(sessionId, { status: 'running', activeTurnId: uuid(50) })
  expect(run('agent.session.configure', { sessionId })).toMatchObject({ code: 'session_busy' })
})

test('does not configure a session during a turn', () => {
  const { create, force, run, events, effects } = setup()
  const sessionId = create()
  force(sessionId, { status: 'running', activeTurnId: uuid(50) })
  expect(run('agent.session.configure', { sessionId, model: 'opus' })).toMatchObject({
    code: 'session_busy',
  })
  expect(events).toEqual([])
  expect(effects.filter((e) => e.type === 'agent.configure')).toEqual([])
})

test.each([
  ['model', { modelSwitch: false }, { model: 'opus' }],
  ['model reset', { modelSwitch: false }, { model: null }],
  ['effort', { effortSwitch: false }, { effort: 'low' }],
  ['effort reset', { effortSwitch: false }, { effort: null }],
  ['permission mode', {}, { permissionMode: 'acceptEdits' }],
])('refuses a %s the provider cannot change', (_name, limits, changes) => {
  const { create, session, run, events } = setup({ capabilities: limits })
  const sessionId = create()
  expect(run('agent.session.configure', { sessionId, ...changes })).toMatchObject({
    code: 'mode_unsupported',
  })
  expect(events).toEqual([])
  expect(session(sessionId).requested).toEqual({
    model: 'sonnet',
    effort: 'high',
    permissionMode: 'default',
  })
})

test('asks the runtime to stop and waits for confirmation before releasing the turn', () => {
  const { create, session, force, run, events, effects } = setup()
  const sessionId = create()
  force(sessionId, { status: 'running', activeTurnId: uuid(50) })
  expect(run('agent.session.stop', { sessionId })).toMatchObject({ status: 'accepted' })
  expect(events.map((e) => e.type)).toEqual(['agent.stop_requested'])
  expect(effects.at(-1)).toEqual({
    type: 'agent.stop',
    lane: 'agent:' + sessionId,
    payload: { sessionId, stopId: expect.any(String) },
  })
  expect(session(sessionId)).toMatchObject({ status: 'interrupting', activeTurnId: uuid(50) })
})

test('deletes a session with its items and requests, and stops its process', () => {
  const { storage, create, run, events, effects } = setup()
  const sessionId = create()
  const other = create()
  const put = (collection: string, id: string, owner: string) =>
    storage.applyOps([{ op: 'upsert', collection, entity: { id, sessionId: owner } }])
  for (let n = 0; n < 1200; n++) put(AGENT_ITEMS_COLLECTION, uuid(10_000 + n), sessionId)
  put(AGENT_ITEMS_COLLECTION, uuid(20), other)
  put(AGENT_REQUESTS_COLLECTION, uuid(30), sessionId)
  put(AGENT_REQUESTS_COLLECTION, uuid(31), other)
  expect(run('agent.session.delete', { sessionId })).toMatchObject({ status: 'accepted' })
  expect(events.map((e) => e.type)).toEqual(['agent.session_deleted'])
  expect(effects.at(-1)).toEqual({
    type: 'agent.stop',
    lane: 'agent:' + sessionId,
    payload: { sessionId },
  })
  expect(storage.list(AGENT_SESSIONS_COLLECTION).map((x) => x.id)).toEqual([other])
  expect(storage.list(AGENT_ITEMS_COLLECTION).map((x) => x.id)).toEqual([uuid(20)])
  expect(storage.list(AGENT_REQUESTS_COLLECTION).map((x) => x.id)).toEqual([uuid(31)])
  expect(run('agent.session.stop', { sessionId })).toMatchObject({ code: 'session_not_found' })
})

test('review rename uses a durable title revision, rejects ABA and emits no provider effect', () => {
  const h = setup({ capabilities: { permissionModes: [{ id: 'read-only', risk: 'supervised' }] } })
  expect(
    h.run('project.inspection.complete', {
      projectId: h.projectId,
      status: 'ok',
      isGitRepo: false,
    }),
  ).toMatchObject({ status: 'accepted' })
  const sessionId = h.create({
    provider: 'openai-review',
    title: 'Original',
    model: null,
    effort: null,
    permissionMode: 'read-only',
  })
  expect(h.session(sessionId).titleRevision).toBeUndefined()
  const save = (expectedTitle: string | null, expectedTitleRevision: number, title: string) =>
    h.run('agent.reviewSession.rename', {
      projectId: h.projectId,
      sessionId,
      expectedTitle,
      expectedTitleRevision,
      title,
    })
  const first = save('Original', 0, 'First')
  expect(first.status).toBe('accepted')
  if (first.status !== 'accepted') throw Error('Rename not accepted')
  expect(h.session(sessionId)).toMatchObject({ title: 'First', titleRevision: first.position })
  const second = save('First', first.position, 'Original')
  if (second.status !== 'accepted') throw Error('Rename not accepted')
  expect(second.position).toBeGreaterThan(first.position)
  expect(h.session(sessionId)).toMatchObject({ title: 'Original', titleRevision: second.position })
  expect(save('Original', 0, 'Stale')).toMatchObject({ status: 'rejected', code: 'title_conflict' })
  expect(save('Original', second.position, 'Original')).toMatchObject({
    status: 'rejected',
    code: 'title_unchanged',
  })
  expect(h.events.map((e) => e.type)).toEqual(['agent.session_renamed', 'agent.session_renamed'])
  expect(h.effects.filter((e) => e.type.startsWith('agent.'))).toEqual([])
  // The earlier generic rename projection also advances the title version; it remains unexposed via RPC.
  const old = h.run('agent.session.rename', { sessionId, title: 'Legacy update' })
  if (old.status !== 'accepted') throw Error('Rename not accepted')
  expect(h.session(sessionId).titleRevision).toBe(old.position)
  expect(save('Legacy update', second.position, 'Stale')).toMatchObject({ code: 'title_conflict' })
})
test('review rename refuses wrong project, uninspected project, provider and busy session', () => {
  const h = setup({ capabilities: { permissionModes: [{ id: 'read-only', risk: 'supervised' }] } })
  const sessionId = h.create({
    provider: 'openai-review',
    title: 'Original',
    model: null,
    effort: null,
    permissionMode: 'read-only',
  })
  const input = {
    projectId: h.projectId,
    sessionId,
    expectedTitle: 'Original',
    expectedTitleRevision: 0,
    title: 'Name',
  }
  expect(h.run('agent.reviewSession.rename', input)).toMatchObject({ code: 'project_not_found' })
  expect(
    h.run('project.inspection.complete', {
      projectId: h.projectId,
      status: 'ok',
      isGitRepo: false,
    }),
  ).toMatchObject({ status: 'accepted' })
  expect(h.run('agent.reviewSession.rename', { ...input, projectId: uuid(99) })).toMatchObject({
    code: 'project_not_found',
  })
  expect(h.run('agent.reviewSession.rename', { ...input, sessionId: uuid(99) })).toMatchObject({
    code: 'session_not_found',
  })
  h.force(sessionId, { status: 'running' })
  expect(h.run('agent.reviewSession.rename', input)).toMatchObject({ code: 'session_busy' })
  h.force(sessionId, { status: 'idle', provider: 'claude' })
  expect(h.run('agent.reviewSession.rename', input)).toMatchObject({ code: 'session_not_found' })
  expect(h.events.filter((row) => row.type === 'agent.session_renamed')).toEqual([])
  expect(h.effects.filter((e) => e.type.startsWith('agent.'))).toEqual([])
})
