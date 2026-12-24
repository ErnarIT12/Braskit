import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  AGENT_ITEMS_COLLECTION,
  AGENT_SESSIONS_COLLECTION,
  AgentItem,
  AgentSession,
  getProjectReviewTokenUsage,
  getReviewTokenUsage,
  type Scope,
  type Timers,
} from '@braskit/contracts'
import {
  AGENT_COMMANDS,
  AGENT_EFFECTS,
  agentsModule,
  createEventCore,
  PROJECT_COMMANDS,
  PROJECT_INSPECT_EFFECT,
  projectsModule,
  type CancelToken,
  type DomainModule,
} from '@braskit/core'
import { createRpcClient, createRpcServer } from '@braskit/rpc'
import { afterEach, expect, test } from 'vitest'
import { resolveProjectPath } from '../projects/paths.ts'
import { openStateDatabase } from '../storage/database.ts'
import { createSqliteStorage } from '../storage/sqlite-storage.ts'
import { agentDelivery } from './delivery.ts'
import { createOpenAIReviewProvider } from './openai-review-provider.ts'
import { createAgentPreviews } from './preview.ts'
import { readOnlyCapabilities, type AgentProvider } from './provider.ts'
import { createReviewUsage, REVIEW_USAGE_LIMITS } from './review-usage.ts'
import { projectReviewUsageMethod, reviewUsageMethod } from './rpc.ts'

const measured = { kind: 'reported', inputTokens: 0, outputTokens: 7 } as const
const cleanups: Array<() => void> = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup()
})

function fakeTime() {
  let now = 100_000
  const queued = new Map<object, { at: number; callback: () => void }>()
  const timers: Timers = {
    setTimeout(callback, ms) {
      const token = {}
      queued.set(token, { at: now + ms, callback })
      return token
    },
    clearTimeout(token) {
      queued.delete(token as object)
    },
  }
  return {
    clock: { now: () => now },
    timers,
    get pendingTimers() {
      return queued.size
    },
    advance(ms: number) {
      now += ms
      for (const [token, task] of queued) {
        if (task.at > now) continue
        queued.delete(token)
        task.callback()
      }
    },
  }
}

function reviewProvider(inputTokens = 0, outputTokens = 7): AgentProvider {
  const responseId = 'synthetic-response'
  const item = { id: 'synthetic-output', type: 'message', role: 'assistant' }
  const part = { type: 'output_text', text: 'Synthetic reply' }
  const ref = { item_id: item.id, output_index: 0, content_index: 0 }
  const events = [
    { type: 'response.created', response: { id: responseId } },
    { type: 'response.output_item.added', output_index: 0, item },
    { type: 'response.content_part.added', ...ref, part },
    { type: 'response.content_part.done', ...ref, part },
    { type: 'response.output_item.done', output_index: 0, item },
    {
      type: 'response.completed',
      response: {
        id: responseId,
        status: 'completed',
        output: [{ ...item, content: [part] }],
        usage: { input_tokens: inputTokens, output_tokens: outputTokens, total_tokens: 999 },
      },
    },
  ]
  return createOpenAIReviewProvider(
    { BRASKIT_REVIEW_API_KEY: 'synthetic-test-key', BRASKIT_REVIEW_MODEL: 'synthetic-test-model' },
    async () =>
      new Response(
        events
          .map((event, i) => `data: ${JSON.stringify({ ...event, sequence_number: i })}\n\n`)
          .join(''),
        { headers: { 'Content-Type': 'text/event-stream' } },
      ),
  )!
}

function cancellation() {
  const listeners = new Set<() => void>()
  const signal: { cancelled: boolean; onCancel(listener: () => void): void } = {
    cancelled: false,
    onCancel(listener) {
      listeners.add(listener)
    },
  }
  return {
    signal,
    abort() {
      signal.cancelled = true
      for (const listener of listeners) listener()
    },
  }
}

async function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'braskit-review-usage-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const folder = await resolveProjectPath(dir)
  if (!folder.ok) throw Error('Synthetic fixture directory unavailable')
  const time = fakeTime()
  const file = join(dir, 'state.sqlite')
  const state = openStateDatabase(file, { clock: time.clock })
  cleanups.push(() => state.close())
  const storage = createSqliteStorage(state.db)
  let failSettlement = false
  const fault: DomainModule = {
    name: 'synthetic_fault',
    commands: {},
    events: {},
    project(event) {
      if (failSettlement && event.type === 'agent.turn_completed')
        throw Error('Synthetic forced rollback')
      return []
    },
  }
  const core = createEventCore({
    storage,
    modules: [projectsModule, agentsModule, fault],
    clock: time.clock,
    newId: randomUUID,
  })
  const deps = { storage, ...time, isCommitted: () => !state.db.isTransaction }
  const usage = createReviewUsage(deps)
  const previews = createAgentPreviews(() => {})
  const unsubscribe = core.onCommit(usage.committed)
  cleanups.push(() => {
    usage.close()
    previews.close()
    unsubscribe()
  })
  function run(type: string, payload: unknown) {
    const outcome = core.execute({
      type,
      payload,
      id: randomUUID(),
      actor: { kind: 'user', id: 'fixture' },
    })
    if (outcome.status !== 'accepted')
      throw Error('Synthetic command was rejected: ' + outcome.code)
    return outcome.result
  }
  function register(directory: { path: string; pathKey: string }, name: string) {
    const { projectId } = run(PROJECT_COMMANDS.add, {
      path: directory.path,
      pathKey: directory.pathKey,
      name,
    }) as { projectId: string }
    const effect = storage.claimEffects({ now: time.clock.now(), limit: 1 })[0]!
    expect(effect.type).toBe(PROJECT_INSPECT_EFFECT)
    core.settleEffect({
      effectId: effect.id,
      outcome: 'done',
      commands: [
        {
          type: PROJECT_COMMANDS.completeInspection,
          payload: { projectId, status: 'ok', isGitRepo: false },
        },
      ],
    })
    return projectId
  }

  const projectId = register(folder, 'Synthetic project')
  async function addProject() {
    const directory = mkdtempSync(join(tmpdir(), 'braskit-review-usage-other-'))
    cleanups.push(() => rmSync(directory, { recursive: true, force: true }))
    const resolved = await resolveProjectPath(directory)
    if (!resolved.ok) throw Error('Synthetic second fixture directory unavailable')
    return register(resolved, 'Synthetic second project')
  }
  const create = (owner = projectId) =>
    (
      run(AGENT_COMMANDS.create, {
        projectId: owner,
        provider: 'openai-review',
        capabilities: readOnlyCapabilities,
        title: null,
        model: null,
        effort: null,
        permissionMode: 'read-only',
      }) as { sessionId: string }
    ).sessionId

  function active(sessionId: string) {
    const session = AgentSession.parse(storage.get(AGENT_SESSIONS_COLLECTION, sessionId))
    if (session.activeTurnId === null) throw Error('Synthetic active turn not present')
    return { projectId: session.projectId, sessionId, turnId: session.activeTurnId }
  }

  async function answer(
    sessionId = create(),
    provider = reviewProvider(),
    options: { cancel?: CancelToken; retry?: string } = {},
  ) {
    if (options.retry) run(AGENT_COMMANDS.retry, { sessionId, turnId: options.retry })
    else
      run(AGENT_COMMANDS.send, {
        sessionId,
        messageId: randomUUID(),
        text: 'Synthetic prompt',
        mode: 'turn',
      })
    const scope = active(sessionId)
    const effect = storage.claimEffects({ now: time.clock.now(), limit: 1 })[0]!
    expect(effect.type).toBe(AGENT_EFFECTS.deliver)
    const commands = await agentDelivery(core, storage, provider, time.clock, previews, usage).run(
      effect.payload,
      {
        effectId: effect.id,
        attempt: effect.attempts,
        cancel: options.cancel ?? cancellation().signal,
      },
    )
    return {
      scope,
      effectId: effect.id,
      commands,
      settle() {
        core.settleEffect({ effectId: effect.id, outcome: 'done', commands })
      },
    }
  }

  function settleStop(sessionId: string) {
    const effect = storage.claimEffects({ now: time.clock.now(), limit: 1 })[0]!
    const session = AgentSession.parse(storage.get(AGENT_SESSIONS_COLLECTION, sessionId))
    expect(effect.type).toBe(AGENT_EFFECTS.stop)
    expect(effect.payload).toEqual({ sessionId, stopId: session.stopId })
    core.settleEffect({
      effectId: effect.id,
      outcome: 'done',
      commands: [
        {
          type: AGENT_COMMANDS.observe,
          payload: {
            sessionId,
            observation: {
              type: 'stopped',
              turnId: session.activeTurnId,
              stopId: session.stopId,
              reason: 'user',
            },
          },
        },
      ],
    })
  }
  const items = (sessionId: string) =>
    storage.listWhere(AGENT_ITEMS_COLLECTION, { sessionId }).map((row) => AgentItem.parse(row))
  return {
    core,
    storage,
    usage,
    time,
    run,
    create,
    addProject,
    answer,
    items,
    settleStop,
    state,
    deps,
    file,
    fail(value: boolean) {
      failSettlement = value
    },
  }
}

test('exact real SQLite settlement makes only the latest scoped measured success available', async () => {
  const f = await fixture()
  const attempt = await f.answer()
  expect(f.usage.get(attempt.scope)).toBeUndefined()
  const firstPosition = f.core.position()
  attempt.settle()
  expect(f.core.position()).toBeGreaterThan(firstPosition)
  const reopened = createReviewUsage(f.deps)
  expect(reopened.get(attempt.scope)).toBeUndefined()
  reopened.close()
  const copy = f.usage.get(attempt.scope)
  expect(copy).toEqual(measured)
  if (copy) copy.inputTokens = 999
  expect(f.usage.get(attempt.scope)).toEqual(measured)
  for (const key of ['projectId', 'sessionId', 'turnId'])
    expect(f.usage.get({ ...attempt.scope, [key]: randomUUID() })).toBeUndefined()
  expect(f.items(attempt.scope.sessionId)).toContainEqual(
    expect.objectContaining({
      kind: 'turn_end',
      outcome: 'success',
      usage: null,
      costUsd: null,
    }),
  )
  const newAttempt = await f.answer(attempt.scope.sessionId)
  expect(f.usage.get(attempt.scope)).toBeUndefined()
  newAttempt.settle()
  expect(f.usage.get(newAttempt.scope)).toEqual(measured)
  expect(f.usage.get(attempt.scope)).toBeUndefined()
})

test('a rollback emits no commit, and later unrelated or duplicate commits do not promote the stage', async () => {
  const f = await fixture()
  const attempt = await f.answer()
  const before = f.core.position()
  let published = 0
  f.core.onCommit(() => published++)
  f.fail(true)
  expect(() => attempt.settle()).toThrow('Synthetic forced rollback')
  expect(published).toBe(0)
  expect(f.core.position()).toBe(before)
  expect(f.items(attempt.scope.sessionId).some(({ kind }) => kind === 'assistant_text')).toBe(false)
  expect(f.usage.get(attempt.scope)).toBeUndefined()
  f.fail(false)
  f.run(PROJECT_COMMANDS.rename, {
    projectId: attempt.scope.projectId,
    name: 'Synthetic unrelated',
  })
  expect(published).toBe(1)
  f.core.settleEffect({ effectId: attempt.effectId, outcome: 'done', commands: [] })
  expect(f.usage.get(attempt.scope)).toBeUndefined()
  f.time.advance(REVIEW_USAGE_LIMITS.pendingMs)
  expect(f.time.pendingTimers).toBe(0)
  attempt.settle()
  expect(f.items(attempt.scope.sessionId)).toContainEqual(
    expect.objectContaining({ kind: 'turn_end', outcome: 'success' }),
  )
  expect(f.usage.get(attempt.scope)).toBeUndefined()
})

test('fences a nested core notification before the real outer SQLite commit or rollback', async () => {
  const f = await fixture()
  const attempt = await f.answer()
  let nested = false
  f.core.onCommit(() => {
    nested ||= f.state.db.isTransaction
  })
  expect(() =>
    f.storage.transaction(() => {
      attempt.settle()
      expect(f.state.db.isTransaction).toBe(true)
      expect(f.usage.get(attempt.scope)).toBeUndefined()
      throw Error('Synthetic outer rollback')
    }),
  ).toThrow('Synthetic outer rollback')
  expect(nested).toBe(true)
  expect(f.items(attempt.scope.sessionId).some(({ kind }) => kind === 'turn_end')).toBe(false)
  expect(f.usage.get(attempt.scope)).toBeUndefined()
})

test('an outer SQLite stop then ack commit erases confirmed usage even when final rows look idle', async () => {
  const f = await fixture()
  const load = await f.answer()
  load.settle()
  const read = () =>
    AgentSession.parse(f.storage.get(AGENT_SESSIONS_COLLECTION, load.scope.sessionId))
  const before = read()
  expect(f.usage.get(load.scope)).toEqual(measured)
  f.storage.transaction(() => {
    f.run(AGENT_COMMANDS.stop, { sessionId: load.scope.sessionId })
    f.settleStop(load.scope.sessionId)
    expect(f.state.db.isTransaction).toBe(true)
    expect(f.usage.get(load.scope)).toBeUndefined()
  })
  expect(read()).toMatchObject({ status: 'idle', activeTurnId: null, nextSeq: before.nextSeq })
  expect(f.items(load.scope.sessionId)).toContainEqual(
    expect.objectContaining({ kind: 'turn_end', outcome: 'success' }),
  )
  expect(f.usage.get(load.scope)).toBeUndefined()
  expect(f.time.pendingTimers).toBe(0)
})

test('same-batch success from the wrong effect or without the exact assistant item never promotes', async () => {
  for (const mismatch of ['effect', 'assistant', 'without-assistant'] as const) {
    const f = await fixture()
    const attempt = await f.answer()
    const commands = attempt.commands.map((command, index) => {
      if (mismatch !== 'assistant' || index !== 1) return command
      const payload = command.payload as { observation: { item: { id: string } } }
      return {
        ...command,
        payload: {
          ...payload,
          observation: {
            ...payload.observation,
            item: { ...payload.observation.item, id: randomUUID() },
          },
        },
      }
    })
    if (mismatch === 'without-assistant') commands.splice(1, 1)
    f.core.settleEffect({
      effectId: mismatch === 'effect' ? attempt.effectId + 100 : attempt.effectId,
      outcome: 'done',
      commands,
    })
    expect(f.items(attempt.scope.sessionId)).toContainEqual(
      expect.objectContaining({ kind: 'turn_end', outcome: 'success' }),
    )
    expect(f.usage.get(attempt.scope)).toBeUndefined()
  }
})

test('stop, cancellation, and late or ambiguous provider callbacks cannot retain a report', async () => {
  const f = await fixture()
  const stopped = await f.answer()
  f.run(AGENT_COMMANDS.stop, { sessionId: stopped.scope.sessionId })
  stopped.settle()
  expect(f.items(stopped.scope.sessionId)).toContainEqual(
    expect.objectContaining({ kind: 'turn_end', outcome: 'interrupted' }),
  )
  expect(f.usage.get(stopped.scope)).toBeUndefined()
  f.settleStop(stopped.scope.sessionId)

  const cancel = cancellation()
  const cancelled = await f.answer(
    f.create(),
    {
      id: 'openai-review',
      async run({ onReviewTokenReport }) {
        onReviewTokenReport?.(measured)
        cancel.abort()
        return 'Synthetic reply'
      },
    },
    { cancel: cancel.signal },
  )
  cancelled.settle()
  expect(f.usage.get(cancelled.scope)).toBeUndefined()

  let late: (() => void) | undefined
  const lateOnly = await f.answer(f.create(), {
    id: 'openai-review',
    async run({ onReviewTokenReport }) {
      late = () => onReviewTokenReport?.(measured)
      return 'Synthetic reply'
    },
  })
  late?.()
  lateOnly.settle()
  expect(f.usage.get(lateOnly.scope)).toBeUndefined()

  const duplicate = await f.answer(f.create(), {
    id: 'openai-review',
    async run({ onReviewTokenReport }) {
      onReviewTokenReport?.(measured)
      onReviewTokenReport?.({ ...measured, inputTokens: 2 })
      return 'Synthetic reply'
    },
  })
  duplicate.settle()
  expect(f.usage.get(duplicate.scope)).toBeUndefined()
})

test('unknown and failed runs are not measured; a manual retry belongs only to its fresh turn', async () => {
  const f = await fixture()
  const unknown = await f.answer(f.create(), {
    id: 'openai-review',
    async run({ onReviewTokenReport }) {
      onReviewTokenReport?.({ kind: 'missing' })
      return 'Synthetic reply'
    },
  })
  unknown.settle()
  expect(f.usage.get(unknown.scope)).toBeUndefined()

  const failed = await f.answer(f.create(), {
    id: 'openai-review',
    async run({ onReviewTokenReport }) {
      onReviewTokenReport?.(measured)
      throw Error('Synthetic failure after candidate report')
    },
  })
  failed.settle()
  expect(f.usage.get(failed.scope)).toBeUndefined()
  const retry = await f.answer(failed.scope.sessionId, reviewProvider(), {
    retry: failed.scope.turnId,
  })
  retry.settle()
  expect(retry.scope.turnId).not.toBe(failed.scope.turnId)
  expect(f.usage.get(failed.scope)).toBeUndefined()
  expect(f.usage.get(retry.scope)).toEqual(measured)
})

test('project removal, session removal and shutdown end access without changing durable items', async () => {
  const f = await fixture()
  const deletedSession = await f.answer()
  const deletedProject = await f.answer()
  deletedSession.settle()
  deletedProject.settle()
  f.run(AGENT_COMMANDS.remove, { sessionId: deletedSession.scope.sessionId })
  expect(f.usage.get(deletedSession.scope)).toBeUndefined()
  expect(f.usage.get(deletedProject.scope)).toEqual(measured)
  f.run(PROJECT_COMMANDS.remove, { projectId: deletedProject.scope.projectId })
  expect(f.usage.get(deletedProject.scope)).toBeUndefined()
  expect(f.items(deletedProject.scope.sessionId)).toContainEqual(
    expect.objectContaining({ kind: 'turn_end', outcome: 'success' }),
  )

  const fresh = await fixture()
  const closed = await fresh.answer()
  fresh.usage.close()
  expect(fresh.time.pendingTimers).toBe(0)
  closed.settle()
  expect(fresh.usage.get(closed.scope)).toBeUndefined()
  expect(fresh.time.pendingTimers).toBe(0)
})

test('bound pending and retained entries and expire them using one explicit clock timer', async () => {
  const f = await fixture()
  const pending = []
  for (let i = 0; i <= REVIEW_USAGE_LIMITS.pendingCount; i++) pending.push(await f.answer())
  expect(f.time.pendingTimers).toBe(1)
  pending[0]!.settle()
  expect(f.usage.get(pending[0]!.scope)).toBeUndefined()
  pending.at(-1)!.settle()
  expect(f.usage.get(pending.at(-1)!.scope)).toEqual(measured)
  f.time.advance(REVIEW_USAGE_LIMITS.pendingMs)
  pending[1]!.settle()
  expect(f.usage.get(pending[1]!.scope)).toBeUndefined()

  const first = pending.at(-1)!.scope
  let latest = first
  for (let i = 0; i < REVIEW_USAGE_LIMITS.retainedCount; i++) {
    const attempt = await f.answer()
    attempt.settle()
    latest = attempt.scope
  }
  expect(f.usage.get(first)).toBeUndefined()
  expect(f.usage.get(latest)).toEqual(measured)
  expect(f.time.pendingTimers).toBe(1)
  f.time.advance(REVIEW_USAGE_LIMITS.retainedMs)
  expect(f.time.pendingTimers).toBe(0)
  expect(f.usage.get(latest)).toBeUndefined()

  const clockMoved = await f.answer()
  clockMoved.settle()
  expect(f.usage.get(clockMoved.scope)).toEqual(measured)
  f.time.advance(-100)
  expect(f.usage.get(clockMoved.scope)).toBeUndefined()
  expect(f.time.pendingTimers).toBe(0)
})

test('read RPC serves exact durable SQLite scope, generic misses, and only bounded remaining time', async () => {
  const f = await fixture()
  const attempt = await f.answer()
  const server = createRpcServer({
    methods: [reviewUsageMethod(f.usage), projectReviewUsageMethod(f.usage)],
    topics: [],
    position: () => f.core.position(),
  })
  function connect(scopes: Scope[]) {
    const client = createRpcClient({ timers: f.time.timers })
    let receive = (_text: string) => {}
    let close = () => {}
    server.connect(
      {
        send: (text) => client.receive(text),
        onMessage: (listener) => {
          receive = listener
        },
        onClose: (listener) => {
          close = listener
        },
        close: () => close(),
      },
      { id: randomUUID(), scopes },
    )
    client.attach({ send: (text) => receive(text) })
    cleanups.push(() => {
      client.dispose()
      close()
    })
    return client
  }

  const reader = connect(['read'])
  const writeOnly = connect(['write'])
  const project = { projectId: attempt.scope.projectId }
  expect(getProjectReviewTokenUsage.scope).toBe('read')
  expect(getProjectReviewTokenUsage.replay).toBe(false)
  expect(getProjectReviewTokenUsage.params.safeParse(attempt.scope).success).toBe(false)
  await expect(reader.call(getProjectReviewTokenUsage, project)).resolves.toEqual({
    kind: 'unavailable',
  })
  await expect(writeOnly.call(getProjectReviewTokenUsage, project)).rejects.toMatchObject({
    code: 'forbidden',
  })
  expect(getReviewTokenUsage.scope).toBe('read')
  expect(getReviewTokenUsage.replay).toBe(false)
  expect(getReviewTokenUsage.params.safeParse({ ...attempt.scope, extra: 'reject' }).success).toBe(
    false,
  )
  expect(
    getReviewTokenUsage.params.safeParse({ ...attempt.scope, turnId: 'not-an-id' }).success,
  ).toBe(false)
  expect(getReviewTokenUsage.result.safeParse({ ...measured, validForMs: 0 }).success).toBe(false)
  expect(getReviewTokenUsage.result.safeParse({ ...measured, validForMs: 300001 }).success).toBe(
    false,
  )
  expect(
    getReviewTokenUsage.result.safeParse({ ...measured, validForMs: 1, cost: 10 }).success,
  ).toBe(false)
  expect(
    getReviewTokenUsage.result.safeParse({ kind: 'unavailable', inputTokens: 0 }).success,
  ).toBe(false)

  await expect(reader.call(getReviewTokenUsage, attempt.scope)).resolves.toEqual({
    kind: 'unavailable',
  })
  attempt.settle()
  f.time.advance(45)
  await expect(reader.call(getReviewTokenUsage, attempt.scope)).resolves.toEqual({
    ...measured,
    validForMs: REVIEW_USAGE_LIMITS.retainedMs - 45,
  })
  await expect(reader.call(getProjectReviewTokenUsage, project)).resolves.toEqual({
    ...measured,
    contributingSessions: 1,
    validForMs: REVIEW_USAGE_LIMITS.retainedMs - 45,
  })
  await expect(
    reader.call(getProjectReviewTokenUsage, { projectId: randomUUID() }),
  ).resolves.toEqual({ kind: 'unavailable' })
  await expect(writeOnly.call(getReviewTokenUsage, attempt.scope)).rejects.toMatchObject({
    code: 'forbidden',
  })
  for (const field of ['projectId', 'sessionId', 'turnId'])
    await expect(
      reader.call(getReviewTokenUsage, { ...attempt.scope, [field]: randomUUID() }),
    ).resolves.toEqual({ kind: 'unavailable' })
  f.time.advance(REVIEW_USAGE_LIMITS.retainedMs)
  await expect(reader.call(getReviewTokenUsage, attempt.scope)).resolves.toEqual({
    kind: 'unavailable',
  })
})

test('project usage counts only each latest settled session and respects its earliest lease', async () => {
  const f = await fixture()
  const a = await f.answer()
  const project = a.scope.projectId
  expect(f.usage.readProject(project)).toBeUndefined()
  a.settle()
  f.time.advance(10)
  const b = await f.answer()
  b.settle()
  const pos = f.core.position()
  expect(f.usage.readProject(project)).toEqual({
    contributingSessions: 2,
    inputTokens: 0,
    outputTokens: 14,
    validForMs: REVIEW_USAGE_LIMITS.retainedMs - 10,
  })
  expect(f.core.position()).toBe(pos)
  expect(f.usage.readProject(randomUUID())).toBeUndefined()
  const reopened = createReviewUsage(f.deps)
  expect(reopened.readProject(project)).toBeUndefined()
  reopened.close()
  f.time.advance(REVIEW_USAGE_LIMITS.retainedMs - 10)
  expect(f.usage.readProject(project)).toEqual({
    contributingSessions: 1,
    inputTokens: 0,
    outputTokens: 7,
    validForMs: 10,
  })
  const latest = await f.answer(b.scope.sessionId)
  expect(f.usage.readProject(project)).toBeUndefined()
  latest.settle()
  expect(f.usage.readProject(project)).toEqual({
    contributingSessions: 1,
    inputTokens: 0,
    outputTokens: 7,
    validForMs: REVIEW_USAGE_LIMITS.retainedMs,
  })
  f.time.advance(REVIEW_USAGE_LIMITS.retainedMs)
  expect(f.usage.readProject(project)).toBeUndefined()
})

test('simultaneously retained measured sessions stay isolated by registered project', async () => {
  const f = await fixture()
  const projectB = await f.addProject()
  const firstA = await f.answer()
  const projectA = firstA.scope.projectId
  expect(projectA).not.toBe(projectB)
  firstA.settle()
  const lease = REVIEW_USAGE_LIMITS.retainedMs

  f.time.advance(20)
  const firstB = await f.answer(f.create(projectB), reviewProvider(11, 13))
  expect(firstB.scope.projectId).toBe(projectB)
  expect(f.usage.readProject(projectB)).toBeUndefined()
  firstB.settle()
  expect(f.usage.readProject(projectA)).toEqual({
    contributingSessions: 1,
    inputTokens: 0,
    outputTokens: 7,
    validForMs: lease - 20,
  })
  expect(f.usage.readProject(projectB)).toEqual({
    contributingSessions: 1,
    inputTokens: 11,
    outputTokens: 13,
    validForMs: lease,
  })

  f.time.advance(10)
  const secondB = await f.answer(f.create(projectB), reviewProvider(17, 19))
  secondB.settle()
  expect(f.usage.readProject(projectB)).toEqual({
    contributingSessions: 2,
    inputTokens: 28,
    outputTokens: 32,
    validForMs: lease - 10,
  })

  f.time.advance(10)
  const latestB = await f.answer(firstB.scope.sessionId, reviewProvider(23, 29))
  expect(f.usage.readProject(projectB)).toEqual({
    contributingSessions: 1,
    inputTokens: 17,
    outputTokens: 19,
    validForMs: lease - 10,
  })
  latestB.settle()
  const pos = f.core.position()
  expect(f.usage.get(firstB.scope)).toBeUndefined()
  expect(f.usage.readProject(projectB)).toEqual({
    contributingSessions: 2,
    inputTokens: 40,
    outputTokens: 48,
    validForMs: lease - 10,
  })
  expect(f.usage.readProject(projectA)).toEqual({
    contributingSessions: 1,
    inputTokens: 0,
    outputTokens: 7,
    validForMs: lease - 40,
  })
  expect(f.core.position()).toBe(pos)

  f.time.advance(lease - 40)
  expect(f.usage.readProject(projectA)).toBeUndefined()
  expect(f.usage.readProject(projectB)).toEqual({
    contributingSessions: 2,
    inputTokens: 40,
    outputTokens: 48,
    validForMs: 30,
  })
  f.run(PROJECT_COMMANDS.remove, { projectId: projectB })
  expect(f.usage.readProject(projectB)).toBeUndefined()
})
