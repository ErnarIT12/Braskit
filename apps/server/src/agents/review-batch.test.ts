import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  AGENT_ITEMS_COLLECTION,
  AGENT_SESSIONS_COLLECTION,
  AgentItem,
  ReviewBatchReceipt,
  RECENT_REVIEW_BATCH_LIMIT,
  listReviewBatches,
  getReviewBatch,
  getReviewBatchSupport,
  MAX_REVIEW_BATCH_TEXT,
  startReviewBatch,
  type Scope,
  type Timers,
} from '@braskit/contracts'
import {
  AGENT_COMMANDS,
  AGENT_EFFECTS,
  readOnlyReviewCapabilities,
  MAX_REVIEW_BATCH_RECEIPTS,
  PROJECT_COMMANDS,
  REVIEW_BATCH_COMMAND,
  agentsModule,
  createEffectWorker,
  createEventCore,
  projectsModule,
  type DomainModule,
} from '@braskit/core'
import { createRpcClient, createRpcServer } from '@braskit/rpc'
import { afterEach, expect, test, vi } from 'vitest'
import { resolveProjectPath } from '../projects/paths.ts'
import { openStateDatabase } from '../storage/database.ts'
import { buildListQuery, createSqliteStorage } from '../storage/sqlite-storage.ts'
import { agentDelivery, recoverPendingDeliveries } from './delivery.ts'
import { createAgentPreviews } from './preview.ts'
import type { AgentProvider } from './provider.ts'
import { reviewBatchMethods } from './review-batch.ts'
import { reviewBatchHistoryMethod } from './review-batch-history.ts'

const cleanup: Array<() => void | Promise<void>> = []
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close()
})

const timers: Timers = {
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (token) => clearTimeout(token as NodeJS.Timeout),
}
const clock = { now: () => 10_000 }
const privateMarker = 'synthetic-private-storage-error'

async function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'braskit-review-batch-'))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'state.sqlite')
  let state = openStateDatabase(file, { clock })
  cleanup.push(() => state.close())
  let storage = createSqliteStorage(state.db)
  let failAtSecondMessage = false
  let messages = 0
  let failOutsideTransaction = false
  let failAfterExecute = false
  let failReceiptRead = false
  let failReceiptCount = false
  function injectFaults() {
    const position = storage.position
    storage.position = () => {
      if (failOutsideTransaction && !state.db.isTransaction) throw Error(privateMarker)
      return position()
    }
    const receipt = storage.findReceipt
    storage.findReceipt = (id) => {
      if (failReceiptRead) throw SyntaxError(privateMarker)
      return receipt(id)
    }
    const count = storage.countAcceptedReceipts
    storage.countAcceptedReceipts = (type, limit) => {
      if (failReceiptCount) throw Error(privateMarker)
      return count(type, limit)
    }
  }
  injectFaults()
  const logger = { error: vi.fn(), warn: vi.fn() }
  const fault: DomainModule = {
    name: 'batch-fault',
    commands: {},
    events: {},
    project(event) {
      if (failAtSecondMessage && event.type === 'agent.message_submitted' && ++messages === 2) {
        throw Error('Synthetic write failure')
      }
      return []
    },
  }
  const withCore = () =>
    createEventCore({
      storage,
      clock,
      newId: randomUUID,
      modules: [projectsModule, agentsModule, fault],
    })
  let core = withCore()

  async function add(name: string) {
    const path = join(dir, name)
    mkdirSync(path)
    const folder = await resolveProjectPath(path)
    if (!folder.ok) throw Error('Synthetic project folder unavailable')
    const added = core.execute({
      id: randomUUID(),
      type: PROJECT_COMMANDS.add,
      actor: { kind: 'user', id: 'fixture' },
      payload: { path: folder.path, pathKey: folder.pathKey, name },
    })
    if (added.status !== 'accepted') throw Error('Synthetic project not added')
    const { projectId } = added.result as { projectId: string }
    const [effect] = storage.claimEffects({ now: clock.now(), limit: 1 })
    if (!effect) throw Error('Missing project inspection')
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

  const alpha = await add('Alpha')
  const beta = await add('Beta')
  const requests: Array<{ sessionId: string; settle(reply: string): void; fail(): void }> = []
  const provider: AgentProvider = {
    id: 'openai-review',
    async run({ signal, sessionId }) {
      const result = Promise.withResolvers<string>()
      const abort = () => result.reject(Error('Synthetic abort'))
      signal.throwIfAborted()
      signal.addEventListener('abort', abort, { once: true })
      requests.push({ sessionId, settle: result.resolve, fail: abort })
      try {
        return await result.promise
      } finally {
        signal.removeEventListener('abort', abort)
      }
    },
  }
  function connectServer(selected?: AgentProvider) {
    const actual = core
    const commandPort = {
      ...actual,
      execute(command: Parameters<typeof actual.execute>[0]) {
        const outcome = actual.execute(command)
        if (
          failAfterExecute &&
          command.type === REVIEW_BATCH_COMMAND &&
          outcome.status === 'accepted'
        ) {
          failAfterExecute = false
          throw Error(privateMarker)
        }
        return outcome
      },
    }
    const server = createRpcServer({
      methods: [
        ...reviewBatchMethods(commandPort, storage, selected),
        reviewBatchHistoryMethod(state.db, storage),
      ],
      topics: [],
      logger,
      position: () => actual.position(),
    })
    return (scopes: Scope[] = ['read', 'write'], deaf = false) => {
      const client = createRpcClient({ timers })
      let receive = (_text: string) => {}
      let close = () => {}
      server.connect(
        {
          send: (text) => {
            if (!deaf) client.receive(text)
          },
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
      cleanup.push(() => {
        client.dispose()
        close()
      })
      return client
    }
  }
  function startWorker() {
    const previews = createAgentPreviews(() => {})
    const worker = createEffectWorker({
      core,
      storage,
      handlers: {
        [AGENT_EFFECTS.deliver]: agentDelivery(core, storage, provider, clock, previews),
      },
      clock,
      timers,
    })
    const dispose = core.onCommit(() => worker.wake())
    cleanup.push(async () => {
      dispose()
      await worker.stop()
      previews.close()
    })
    worker.start()
    return worker
  }
  function reopen() {
    state.close()
    state = openStateDatabase(file, { clock })
    storage = createSqliteStorage(state.db)
    injectFaults()
    core = withCore()
    recoverPendingDeliveries(core, storage)
  }
  return {
    alpha,
    beta,
    provider,
    requests,
    connectServer,
    startWorker,
    reopen,
    get core() {
      return core
    },
    get storage() {
      return storage
    },
    get db() {
      return state.db
    },
    fail() {
      failAtSecondMessage = true
    },
    failPostCommit() {
      failAfterExecute = true
    },
    failNontransactionalPositionRead() {
      failOutsideTransaction = true
    },
    failReading(value: boolean) {
      failReceiptRead = value
    },
    failCounting(value: boolean) {
      failReceiptCount = value
    },
    logger,
  }
}

function input(projectId: string) {
  return {
    projectId,
    runId: randomUUID(),
    acknowledged: true as const,
    texts: ['Private synthetic first task', 'Private synthetic second task'] as [string, string],
  }
}

test('strict consent and scope checks never create a review session or spend on read', async () => {
  const f = await fixture()
  const connect = f.connectServer(f.provider)
  const action = input(f.alpha)
  for (const scopes of [[], ['read'], ['write']] as Scope[][]) {
    await expect(connect(scopes).call(startReviewBatch, action)).rejects.toMatchObject({
      code: 'forbidden',
    })
  }
  const client = connect()
  expect(startReviewBatch.replay).toBe(false)
  expect(startReviewBatch.params.safeParse({ ...action, acknowledged: false }).success).toBe(false)
  expect(startReviewBatch.params.safeParse({ ...action, texts: ['only one'] }).success).toBe(false)
  const tooLong = { ...action, texts: ['x'.repeat(MAX_REVIEW_BATCH_TEXT + 1), 'second'] }
  expect(startReviewBatch.params.safeParse(tooLong).success).toBe(false)
  await expect(f.connectServer()().call(startReviewBatch, action)).rejects.toMatchObject({
    code: 'rejected',
  })
  expect(await client.call(getReviewBatchSupport, { projectId: f.alpha })).toEqual({
    status: 'configured',
  })
  expect(await client.call(getReviewBatch, { projectId: f.alpha, runId: action.runId })).toEqual({
    kind: 'unknown',
  })
  expect(f.storage.list(AGENT_SESSIONS_COLLECTION)).toEqual([])
  expect(f.requests).toHaveLength(0)
})

test('two actual delivery effects overlap and share one idempotent receipt', async () => {
  const f = await fixture()
  const connect = f.connectServer(f.provider)
  const client = connect()
  const action = input(f.alpha)
  const { runId, projectId } = action
  const receipt = await client.call(startReviewBatch, action)
  const worker = f.startWorker()
  await expect.poll(() => f.requests.length).toBe(2)
  expect(new Set(f.requests.map((request) => request.sessionId))).toEqual(
    new Set(receipt.sessionIds),
  )
  expect(await connect().call(startReviewBatch, action)).toEqual(receipt)
  await expect(connect().call(startReviewBatch, input(f.beta))).rejects.toMatchObject({
    code: 'rejected',
  })
  expect(await client.call(getReviewBatch, { projectId: f.beta, runId })).toEqual({
    kind: 'unknown',
  })
  const status = await client.call(getReviewBatch, { projectId, runId })
  expect(status).toEqual({ kind: 'found', receipt, phases: ['running', 'running'] })
  expect(JSON.stringify(status)).not.toContain('Private synthetic')
  for (const request of f.requests) {
    if (request.sessionId === receipt.sessionIds[0]) request.settle('Synthetic reply')
    else request.fail()
  }
  await worker.idle()
  expect(await client.call(getReviewBatch, { projectId, runId })).toEqual({
    kind: 'found',
    receipt,
    phases: ['completed', 'failed'],
  })
  expect(await client.call(startReviewBatch, action)).toEqual(receipt)
  await worker.idle()
  expect(f.requests).toHaveLength(2)
})

test('a transaction failure cannot leave a receipt, session, or half-sent pair', async () => {
  const f = await fixture()
  const client = f.connectServer(f.provider)()
  const action = input(f.alpha)
  const position = f.core.position()
  f.fail()
  await expect(client.call(startReviewBatch, action)).rejects.toMatchObject({
    code: 'unavailable',
    message: 'Review batch status is unavailable',
  })
  expect(f.core.position()).toBe(position)
  expect(f.core.findOutcome(action.runId, REVIEW_BATCH_COMMAND)).toBeNull()
  expect(f.storage.list(AGENT_SESSIONS_COLLECTION)).toEqual([])
  expect(f.storage.claimEffects({ now: clock.now(), limit: 2 })).toEqual([])
})

test('restart preserves the receipt without starting previously queued work', async () => {
  const f = await fixture()
  const action = input(f.alpha)
  const { runId, projectId } = action
  const client = f.connectServer(f.provider)()
  const receipt = await client.call(startReviewBatch, action)
  expect(await client.call(getReviewBatch, { projectId, runId })).toEqual({
    kind: 'found',
    receipt,
    phases: ['queued', 'queued'],
  })
  expect(f.storage.findReceipt(runId)).toMatchObject({
    type: REVIEW_BATCH_COMMAND,
    outcome: 'accepted',
    result: {
      projectId,
      runId,
      children: receipt.sessionIds.map((sessionId) => ({ sessionId })),
    },
  })
  f.reopen()
  const worker = f.startWorker()
  const after = f.connectServer(f.provider)()
  expect(await after.call(listReviewBatches, { projectId })).toEqual({
    kind: 'ready',
    items: [
      { receipt, acceptedAt: new Date(clock.now()).toISOString(), phases: ['failed', 'failed'] },
    ],
    more: false,
  })
  expect(await after.call(startReviewBatch, action)).toEqual(receipt)
  // Recovery of accepted links must not depend on a currently configured provider or new text.
  const withoutProvider = f.connectServer()()
  expect(
    await withoutProvider.call(startReviewBatch, {
      ...action,
      texts: ['Different synthetic text', 'Still no new delivery'],
    }),
  ).toEqual(receipt)
  expect(await after.call(getReviewBatch, { projectId, runId })).toEqual({
    kind: 'found',
    receipt,
    phases: ['failed', 'failed'],
  })
  await worker.idle()
  expect(f.requests).toHaveLength(0)
})

test('the persistent receipt cap rejects new IDs without expiring accepted IDs', async () => {
  const f = await fixture()
  const action = input(f.alpha)
  const reader = f.connectServer(f.provider)()
  f.storage.transaction(() => {
    for (let index = 0; index < MAX_REVIEW_BATCH_RECEIPTS - 1; index++) {
      f.storage.saveReceipt({
        commandId: randomUUID(),
        type: REVIEW_BATCH_COMMAND,
        receivedAt: clock.now(),
        outcome: 'accepted',
        position: f.core.position(),
        result: null,
      })
    }
  })
  expect(f.storage.countAcceptedReceipts(REVIEW_BATCH_COMMAND, MAX_REVIEW_BATCH_RECEIPTS)).toBe(
    MAX_REVIEW_BATCH_RECEIPTS - 1,
  )
  const receipt = await reader.call(startReviewBatch, action)
  f.reopen()
  const worker = f.startWorker()
  const reopened = f.connectServer(f.provider)()
  expect(await reopened.call(startReviewBatch, action)).toEqual(receipt)
  expect(await reopened.call(getReviewBatch, { projectId: f.alpha, runId: action.runId })).toEqual({
    kind: 'found',
    receipt,
    phases: ['failed', 'failed'],
  })
  expect(await reopened.call(getReviewBatchSupport, { projectId: f.alpha })).toEqual({
    status: 'history_limit',
  })
  await expect(reopened.call(startReviewBatch, input(f.beta))).rejects.toMatchObject({
    code: 'rejected',
    message: 'Review batch history limit reached',
    data: { reason: 'history_limit' },
  })
  await worker.idle()
  expect(f.requests).toHaveLength(0)
})

test('lost start reply only reconciles through a read', async () => {
  const f = await fixture()
  const connect = f.connectServer(f.provider)
  const action = input(f.alpha)
  const deaf = connect(['read', 'write'], true)
  const lost = expect(deaf.call(startReviewBatch, action)).rejects.toMatchObject({
    code: 'unavailable',
  })
  await expect
    .poll(() => f.core.findOutcome(action.runId, REVIEW_BATCH_COMMAND)?.status)
    .toBe('accepted')
  deaf.detach()
  await lost
  const next = connect()
  const snapshot = await next.call(getReviewBatch, { runId: action.runId, projectId: f.alpha })
  expect(snapshot).toMatchObject({ kind: 'found', phases: ['queued', 'queued'] })
  expect(f.storage.list(AGENT_SESSIONS_COLLECTION)).toHaveLength(2)
  expect(f.requests).toHaveLength(0)
})

test('a removed project hides its batch and cannot start or relaunch it', async () => {
  const f = await fixture()
  const client = f.connectServer(f.provider)()
  const action = input(f.alpha)
  await client.call(startReviewBatch, action)
  const removed = f.core.execute({
    id: randomUUID(),
    type: PROJECT_COMMANDS.remove,
    actor: { kind: 'user', id: 'fixture' },
    payload: { projectId: f.alpha },
  })
  expect(removed.status).toBe('accepted')
  const worker = f.startWorker()
  await worker.idle()
  expect(f.requests).toHaveLength(0)
  expect(await client.call(getReviewBatch, { projectId: f.alpha, runId: action.runId })).toEqual({
    kind: 'unknown',
  })
  expect(await client.call(listReviewBatches, { projectId: f.alpha })).toEqual({
    kind: 'unavailable',
  })
  await expect(client.call(startReviewBatch, action)).rejects.toMatchObject({ code: 'rejected' })
  expect(f.core.findOutcome(action.runId, REVIEW_BATCH_COMMAND)?.status).toBe('accepted')
})

test('committed batch wakes an already-idle worker without a second storage read', async () => {
  const f = await fixture()
  const worker = f.startWorker()
  await worker.idle()
  const client = f.connectServer(f.provider)()
  const action = input(f.alpha)
  f.failNontransactionalPositionRead()
  const receipt = await client.call(startReviewBatch, action)
  // No status polling call or worker wake is injected after the start.
  await expect.poll(() => f.requests.length).toBe(2)
  expect(f.storage.findReceipt(action.runId)?.outcome).toBe('accepted')
  expect(new Set(f.requests.map((request) => request.sessionId))).toEqual(
    new Set(receipt.sessionIds),
  )
  for (const request of f.requests) request.settle('Synthetic valid answer')
  await worker.idle()
  expect(f.requests).toHaveLength(2)
  expect(f.logger.error).not.toHaveBeenCalled()
})

test('a failure after a normal core commit keeps the reservation until a read', async () => {
  const f = await fixture()
  const connect = f.connectServer(f.provider)
  const first = connect()
  const other = connect()
  const action = input(f.alpha)
  const competing = input(f.beta)
  const { runId, projectId } = action
  f.failPostCommit()
  await expect(first.call(startReviewBatch, action)).rejects.toMatchObject({
    code: 'unavailable',
    message: 'Review batch status is unavailable',
  })
  expect(f.storage.findReceipt(runId)?.outcome).toBe('accepted')

  await expect(other.call(startReviewBatch, competing)).rejects.toMatchObject({
    code: 'rejected',
    message: 'Another review batch is unresolved',
  })
  expect(f.storage.findReceipt(competing.runId)).toBeNull()
  const history = await other.call(listReviewBatches, { projectId })
  expect(history).toMatchObject({
    kind: 'ready',
    items: [{ receipt: { projectId, runId }, phases: ['queued', 'queued'] }],
  })
  await expect(other.call(startReviewBatch, competing)).rejects.toMatchObject({
    code: 'rejected',
    message: 'Another review batch is unresolved',
  })
  expect(await other.call(getReviewBatch, { projectId: f.beta, runId })).toEqual({
    kind: 'unknown',
  })

  f.failReading(true)
  expect(await first.call(getReviewBatch, { projectId, runId })).toEqual({ kind: 'unknown' })
  await expect(other.call(startReviewBatch, competing)).rejects.toMatchObject({
    code: 'unavailable',
    message: 'Review batch status is unavailable',
  })
  f.failReading(false)

  const group = await first.call(getReviewBatch, { projectId, runId })
  if (group.kind !== 'found') throw Error('Expected the committed review batch receipt')
  expect(group.phases).toEqual(['queued', 'queued'])
  expect(Object.keys(group.receipt).sort()).toEqual(['projectId', 'runId', 'sessionIds'])
  expect(await first.call(startReviewBatch, action)).toEqual(group.receipt)
  await expect(other.call(startReviewBatch, competing)).rejects.toMatchObject({
    code: 'rejected',
    message: 'A review batch is still active',
  })

  const worker = f.startWorker()
  await expect.poll(() => f.requests.length).toBe(2)
  for (const request of f.requests) request.settle('Synthetic valid answer')
  await worker.idle()
  expect(f.requests).toHaveLength(2)
  expect(f.logger.error).not.toHaveBeenCalled()
  expect(f.logger.warn).not.toHaveBeenCalled()
})

test('storage faults in a support probe or an unstarted call do not expose details', async () => {
  const f = await fixture()
  const client = f.connectServer(f.provider)()
  const action = input(f.alpha)
  f.failCounting(true)
  expect(await client.call(getReviewBatchSupport, { projectId: f.alpha })).toEqual({
    status: 'unavailable',
  })
  await expect(client.call(startReviewBatch, action)).rejects.toMatchObject({
    code: 'unavailable',
    message: 'Review batch status is unavailable',
  })
  expect(f.storage.findReceipt(action.runId)).toBeNull()
  expect(f.requests).toHaveLength(0)
  expect(f.logger.error).not.toHaveBeenCalled()
  expect(f.logger.warn).not.toHaveBeenCalled()
})

test('read-only project history reflects original mixed outcomes even after a later retry, with no new work', async () => {
  const f = await fixture()
  const connect = f.connectServer(f.provider)
  const client = connect()
  const action = input(f.alpha)
  const first = await client.call(startReviewBatch, action)
  const worker = f.startWorker()
  await expect.poll(() => f.requests.length).toBe(2)
  const original = f.storage.findReceipt(action.runId)
  if (original?.outcome !== 'accepted') throw Error('Expected an original receipt')
  const privateLink = ReviewBatchReceipt.parse(original.result)
  for (const request of f.requests) {
    if (request.sessionId === first.sessionIds[0]) request.settle('Private synthetic answer')
    else request.fail()
  }
  await worker.idle()
  const reader = f.connectServer(undefined)(['read'])
  const initial = await reader.call(listReviewBatches, { projectId: f.alpha })
  expect(initial).toEqual({
    kind: 'ready',
    items: [
      {
        receipt: first,
        acceptedAt: new Date(clock.now()).toISOString(),
        phases: ['completed', 'failed'],
      },
    ],
    more: false,
  })
  expect(JSON.stringify(initial)).not.toContain('Private synthetic')
  for (const child of privateLink.children) {
    expect(JSON.stringify(initial)).not.toContain(child.messageId)
    expect(JSON.stringify(initial)).not.toContain(child.turnId)
  }
  const retry = f.core.execute({
    id: randomUUID(),
    type: 'agent.turn.retry',
    actor: { kind: 'user', id: 'fixture' },
    payload: {
      sessionId: privateLink.children[1].sessionId,
      turnId: privateLink.children[1].turnId,
    },
  })
  expect(retry.status).toBe('accepted')
  await expect.poll(() => f.requests.length).toBe(3)
  f.requests[2]!.settle('Successful later synthetic retry')
  await worker.idle()

  const other = await client.call(startReviewBatch, input(f.beta))
  await expect.poll(() => f.requests.length).toBe(5)
  for (const request of f.requests.slice(3)) request.settle('Separate synthetic review')
  await worker.idle()
  const position = f.core.position()
  const before = f.db.prepare('SELECT id, status, attempts FROM outbox ORDER BY id').all()
  expect(await reader.call(listReviewBatches, { projectId: f.alpha })).toEqual(initial)
  expect(await reader.call(listReviewBatches, { projectId: f.beta })).toEqual({
    kind: 'ready',
    items: [
      {
        receipt: other,
        acceptedAt: new Date(clock.now()).toISOString(),
        phases: ['completed', 'completed'],
      },
    ],
    more: false,
  })
  expect(await reader.call(listReviewBatches, { projectId: randomUUID() })).toEqual({
    kind: 'unavailable',
  })
  await expect(
    f.connectServer(undefined)(['write']).call(listReviewBatches, { projectId: f.alpha }),
  ).rejects.toMatchObject({ code: 'forbidden' })
  expect(f.core.position()).toBe(position)
  expect(f.db.prepare('SELECT id, status, attempts FROM outbox ORDER BY id').all()).toEqual(before)
  expect(f.requests).toHaveLength(5)
  expect(f.logger.error).not.toHaveBeenCalled()
})

test('bounded history returns the last eight accepted pairs of the exact selected project in commit order', async () => {
  const f = await fixture()
  const accepted: string[] = []
  for (let index = 0; index < RECENT_REVIEW_BATCH_LIMIT + 2; index++) {
    const action = input(f.alpha)
    const result = f.core.execute({
      id: action.runId,
      type: REVIEW_BATCH_COMMAND,
      actor: { kind: 'user', id: 'fixture' },
      payload: action,
    })
    expect(result.status).toBe('accepted')
    accepted.unshift(action.runId)
    if (index === 4) {
      const other = input(f.beta)
      expect(
        f.core.execute({
          id: other.runId,
          type: REVIEW_BATCH_COMMAND,
          actor: { kind: 'user', id: 'fixture' },
          payload: other,
        }).status,
      ).toBe('accepted')
    }
  }
  f.storage.saveReceipt({
    commandId: randomUUID(),
    type: REVIEW_BATCH_COMMAND,
    receivedAt: clock.now(),
    outcome: 'rejected',
    code: 'fixture',
    message: privateMarker,
  })
  const read = f.connectServer(undefined)(['read'])
  const result = await read.call(listReviewBatches, { projectId: f.alpha })
  if (result.kind !== 'ready') throw Error('Expected recent accepted pairs')
  expect(result.more).toBe(true)
  expect(result.items.map((item) => item.receipt.runId)).toEqual(
    accepted.slice(0, RECENT_REVIEW_BATCH_LIMIT),
  )
  expect(result.items.every(({ phases }) => phases[0] === 'queued' && phases[1] === 'queued')).toBe(
    true,
  )
  const other = await read.call(listReviewBatches, { projectId: f.beta })
  expect(other).toMatchObject({
    kind: 'ready',
    more: false,
    items: [{ receipt: { projectId: f.beta } }],
  })
  expect(f.requests).toHaveLength(0)
  expect(JSON.stringify(result)).not.toContain(privateMarker)
  const indexed = f.db
    .prepare(
      "EXPLAIN QUERY PLAN SELECT command_id, position, received_at, result FROM command_receipts WHERE type = 'agent.reviewBatch.start' AND outcome = 'accepted' ORDER BY position DESC, command_id DESC LIMIT ?",
    )
    .all(MAX_REVIEW_BATCH_RECEIPTS + 1)
  expect(
    indexed.some((row) => String(row.detail).includes('command_receipts_review_batches')),
  ).toBe(true)
})

test('malformed, oversized or mismatched durable receipt fails closed instead of appearing as an empty history', async () => {
  const f = await fixture()
  const action = input(f.alpha)
  const client = f.connectServer(f.provider)()
  await client.call(startReviewBatch, action)
  const row = f.storage.findReceipt(action.runId)
  if (row?.outcome !== 'accepted') throw Error('Expected the accepted receipt')
  const read = f.connectServer(undefined)(['read'])
  const update = f.db.prepare('UPDATE command_receipts SET result = ? WHERE command_id = ?')
  for (const raw of [
    'not JSON ' + privateMarker,
    JSON.stringify({ ...ReviewBatchReceipt.parse(row.result), runId: randomUUID() }),
    JSON.stringify({ ...ReviewBatchReceipt.parse(row.result), extra: privateMarker }),
    'x'.repeat(4097),
  ]) {
    update.run(raw, action.runId)
    expect(await read.call(listReviewBatches, { projectId: f.alpha })).toEqual({
      kind: 'unavailable',
    })
  }
  update.run(JSON.stringify(row.result), action.runId)
  expect(await read.call(listReviewBatches, { projectId: f.alpha })).toMatchObject({
    kind: 'ready',
  })
  const duplicate = randomUUID()
  f.storage.saveReceipt({
    commandId: duplicate,
    type: REVIEW_BATCH_COMMAND,
    outcome: 'accepted',
    position: f.core.position() + 1,
    receivedAt: clock.now(),
    result: { ...ReviewBatchReceipt.parse(row.result), runId: duplicate },
  })
  expect(await read.call(listReviewBatches, { projectId: f.alpha })).toEqual({
    kind: 'unavailable',
  })
  expect(f.requests).toHaveLength(0)
  expect(f.logger.error).not.toHaveBeenCalled()
})

test('a corrupted count above the accepted-pair cap fails closed and does not enumerate unbounded receipts', async () => {
  const f = await fixture()
  f.storage.transaction(() => {
    for (let index = 1; index <= MAX_REVIEW_BATCH_RECEIPTS + 1; index++) {
      const runId = randomUUID()
      f.storage.saveReceipt({
        commandId: runId,
        type: REVIEW_BATCH_COMMAND,
        receivedAt: clock.now(),
        outcome: 'accepted',
        position: index,
        result: {
          projectId: f.alpha,
          runId,
          children: Array.from({ length: 2 }, () => ({
            sessionId: randomUUID(),
            messageId: randomUUID(),
            turnId: randomUUID(),
          })),
        },
      })
    }
  })
  const read = f.connectServer(undefined)(['read'])
  expect(await read.call(listReviewBatches, { projectId: f.alpha })).toEqual({
    kind: 'unavailable',
  })
  expect(f.requests).toHaveLength(0)
})

test('discovery never exposes a foreign, non-Review, unlinked or removed child of a schema-valid receipt', async () => {
  const f = await fixture()
  const createUnpaired = (projectId: string, provider: 'openai-review' | 'replay') => {
    const result = f.core.execute({
      id: randomUUID(),
      type: AGENT_COMMANDS.create,
      actor: { kind: 'user', id: 'fixture' },
      payload: {
        projectId,
        provider,
        capabilities: readOnlyReviewCapabilities,
        title: null,
        model: null,
        effort: null,
        permissionMode: 'read-only',
      },
    })
    if (
      result.status !== 'accepted' ||
      typeof result.result !== 'object' ||
      result.result === null ||
      !('sessionId' in result.result) ||
      typeof result.result.sessionId !== 'string'
    )
      throw Error('Expected the local unpaired fixture session')
    return result.result.sessionId
  }
  const foreign = createUnpaired(f.beta, 'openai-review')
  const wrongProvider = createUnpaired(f.alpha, 'replay')
  const unlinked = createUnpaired(f.alpha, 'openai-review')
  const missing = randomUUID()
  const foreignMessageId = randomUUID()
  expect(
    f.core.execute({
      id: randomUUID(),
      type: AGENT_COMMANDS.send,
      actor: { kind: 'user', id: 'fixture' },
      payload: {
        sessionId: foreign,
        messageId: foreignMessageId,
        mode: 'turn',
        text: 'Synthetic foreign message',
      },
    }).status,
  ).toBe('accepted')
  const foreignMessage = AgentItem.parse(f.storage.get(AGENT_ITEMS_COLLECTION, foreignMessageId))
  if (foreignMessage.kind !== 'user_message' || !foreignMessage.turnId)
    throw Error('Expected the foreign first-turn fixture item')
  expect(foreignMessage.sessionId).toBe(foreign)
  expect(foreignMessage.seq).toBe(0)
  const action = input(f.alpha)
  await f.connectServer(f.provider)().call(startReviewBatch, action)
  const stored = f.storage.findReceipt(action.runId)
  if (stored?.outcome !== 'accepted') throw Error('Expected accepted fixture receipt')
  const original = ReviewBatchReceipt.parse(stored.result)
  const legacy = f.connectServer()
  const read = legacy(['read'])
  const writer = legacy()
  const scope = { projectId: f.alpha, runId: action.runId }
  const expectNoLegacyLink = async () => {
    expect(await read.call(getReviewBatch, scope)).toEqual({ kind: 'unknown' })
    await expect(writer.call(startReviewBatch, action)).rejects.toMatchObject({
      code: 'unavailable',
      message: 'Review batch status is unavailable',
    })
  }
  const update = f.db.prepare('UPDATE command_receipts SET result=? WHERE command_id=?')
  const position = f.core.position()
  const effects = f.db.prepare('SELECT id, status, attempts FROM outbox ORDER BY id').all()

  // All are unique, schema-valid IDs not referenced by a second pair receipt.
  // Inserting them as a child must not disclose even a session UUID from another project.
  for (const sessionId of [foreign, wrongProvider, unlinked, missing]) {
    for (const index of [0, 1] as const) {
      const children = original.children.map((child, lane) =>
        lane === index ? { ...child, sessionId } : child,
      )
      const corrupt = ReviewBatchReceipt.parse({ ...original, children })
      update.run(JSON.stringify(corrupt), action.runId)
      const result = await read.call(listReviewBatches, { projectId: f.alpha })
      expect(result).toEqual({ kind: 'unavailable' })
      expect(JSON.stringify(result)).not.toContain(sessionId)
      expect(JSON.stringify(result)).not.toContain(foreign)
      await expectNoLegacyLink()
    }
  }
  // Keep the real Alpha session id, but forge both message and turn ids from a real,
  // independent Beta first turn. The SQL session predicate must reject the item BEFORE
  // app code obtains the foreign projection JSON; checking after a bare get is insufficient.
  const forged = ReviewBatchReceipt.parse({
    ...original,
    children: [
      { ...original.children[0], messageId: foreignMessage.id, turnId: foreignMessage.turnId },
      original.children[1],
    ],
  })
  update.run(JSON.stringify(forged), action.runId)
  const where = {
    sessionId: original.children[0].sessionId,
    turnId: foreignMessage.turnId,
    id: foreignMessage.id,
    kind: 'user_message',
    seq: 0,
  }
  const page = { orderBy: 'seq', direction: 'asc' as const, limit: 2 }
  const { sql, params } = buildListQuery(AGENT_ITEMS_COLLECTION, where, page)
  expect(f.db.prepare(sql).all(...params)).toEqual([])
  const plan = f.db.prepare('EXPLAIN QUERY PLAN ' + sql).all(...params)
  expect(plan.some((row) => String(row.detail).includes('projection_rows_agent_items'))).toBe(true)
  const itemGets: string[] = []
  const itemQueries: Array<{
    where: Readonly<Record<string, string | number>>
    page: unknown
    returned: string[]
  }> = []
  const get = f.storage.get
  const listWhere = f.storage.listWhere
  f.storage.get = (collection, id) => {
    if (collection === AGENT_ITEMS_COLLECTION) itemGets.push(id)
    return get(collection, id)
  }
  f.storage.listWhere = (collection, filters, bounds) => {
    const result = listWhere(collection, filters, bounds)
    if (collection === AGENT_ITEMS_COLLECTION)
      itemQueries.push({
        where: { ...filters },
        page: bounds,
        returned: result.map((row) => row.id),
      })
    return result
  }
  const forgedResult = await read.call(listReviewBatches, { projectId: f.alpha })
  expect(forgedResult).toEqual({ kind: 'unavailable' })
  expect(JSON.stringify(forgedResult)).not.toContain(foreignMessage.id)
  expect(JSON.stringify(forgedResult)).not.toContain(foreignMessage.turnId)
  expect(itemGets).toEqual([])
  expect(itemQueries).toEqual([{ where, page, returned: [] }])
  itemQueries.length = 0
  await expectNoLegacyLink()
  expect(itemGets).toEqual([])
  expect(itemQueries).toEqual([
    { where, page, returned: [] },
    { where, page, returned: [] },
  ])

  // A corrupt accepted receipt is not proof that no work was enqueued.
  update.run(JSON.stringify({ ...original, children: [] }), action.runId)
  await expectNoLegacyLink()

  update.run(JSON.stringify(original), action.runId)
  itemQueries.length = 0
  expect(await writer.call(startReviewBatch, action)).toEqual({
    ...scope,
    sessionIds: original.children.map((child) => child.sessionId),
  })
  // An accepted duplicate needs only the scoped first-turn identities, not phase reads.
  expect(itemQueries).toEqual(
    original.children.map(({ sessionId, messageId, turnId }) => ({
      where: { sessionId, turnId, id: messageId, kind: 'user_message', seq: 0 },
      page,
      returned: [messageId],
    })),
  )
  expect(await read.call(getReviewBatch, scope)).toMatchObject({
    kind: 'found',
    phases: ['queued', 'queued'],
  })
  expect(await read.call(listReviewBatches, { projectId: f.alpha })).toMatchObject({
    kind: 'ready',
    items: [{ receipt: { projectId: f.alpha, runId: action.runId } }],
  })
  expect(itemGets).toEqual([])
  expect(
    itemQueries.some(({ returned }) => returned.includes(original.children[0].messageId)),
  ).toBe(true)
  expect(itemQueries.some(({ returned }) => returned.includes(foreignMessageId))).toBe(false)
  expect(await read.call(listReviewBatches, { projectId: f.beta })).toEqual({
    kind: 'ready',
    items: [],
    more: false,
  })
  expect(f.core.position()).toBe(position)
  expect(f.db.prepare('SELECT id, status, attempts FROM outbox ORDER BY id').all()).toEqual(effects)

  // A real session removal is intentional, but its old receipt must not invent a live link.
  const removed = original.children[0].sessionId
  expect(
    f.core.execute({
      id: randomUUID(),
      type: AGENT_COMMANDS.remove,
      actor: { kind: 'user', id: 'fixture' },
      payload: { sessionId: removed },
    }).status,
  ).toBe('accepted')
  const afterDelete = f.core.position()
  const afterEffects = f.db.prepare('SELECT id, status, attempts FROM outbox ORDER BY id').all()
  const result = await read.call(listReviewBatches, { projectId: f.alpha })
  expect(result).toEqual({ kind: 'unavailable' })
  expect(JSON.stringify(result)).not.toContain(removed)
  await expectNoLegacyLink()
  expect(f.core.position()).toBe(afterDelete)
  expect(f.db.prepare('SELECT id, status, attempts FROM outbox ORDER BY id').all()).toEqual(
    afterEffects,
  )
  expect(f.requests).toHaveLength(0)
  expect(f.logger.error).not.toHaveBeenCalled()
})

test.each([true, false])(
  'deleted accepted child leaves the lost-ack pair unresolved (first child: %s)',
  async (first) => {
    const f = await fixture()
    const connect = f.connectServer(f.provider)
    const writer = connect()
    const read = connect(['read'])
    const action = input(f.alpha)
    const scope = { projectId: f.alpha, runId: action.runId }
    f.failPostCommit()
    await expect(writer.call(startReviewBatch, action)).rejects.toMatchObject({
      code: 'unavailable',
    })
    const stored = f.storage.findReceipt(action.runId)
    if (stored?.outcome !== 'accepted') throw Error('Expected committed receipt')
    const receipt = ReviewBatchReceipt.parse(stored.result)
    const removed = receipt.children[first ? 0 : 1].sessionId
    expect(
      f.core.execute({
        id: randomUUID(),
        type: AGENT_COMMANDS.remove,
        actor: { kind: 'user', id: 'fixture' },
        payload: { sessionId: removed },
      }).status,
    ).toBe('accepted')

    const position = f.core.position()
    const effects = f.db.prepare('SELECT id, status, attempts FROM outbox ORDER BY id').all()
    const expectUnavailable = async () => {
      await expect(writer.call(startReviewBatch, action)).rejects.toMatchObject({
        code: 'unavailable',
        message: 'Review batch status is unavailable',
      })
    }
    const expectUnknown = async () => {
      expect(await read.call(getReviewBatch, scope)).toEqual({ kind: 'unknown' })
    }
    // Both duplicate-start and status recovery must retain the reservation boundary.
    if (first) {
      await expectUnavailable()
      await expectUnknown()
    } else {
      await expectUnknown()
      await expectUnavailable()
    }
    const competing = input(f.beta)
    await expect(writer.call(startReviewBatch, competing)).rejects.toMatchObject({
      code: 'rejected',
      message: 'A review batch is still active',
    })
    expect(f.storage.findReceipt(competing.runId)).toBeNull()
    expect(f.storage.findReceipt(action.runId)).toEqual(stored)
    expect(f.core.position()).toBe(position)
    expect(f.db.prepare('SELECT id, status, attempts FROM outbox ORDER BY id').all()).toEqual(
      effects,
    )
    expect(f.requests).toHaveLength(0)
    expect(f.logger.error).not.toHaveBeenCalled()
  },
)

test('fresh acceptance needs no extra first-turn read, while failed duplicate proof stays uncertain', async () => {
  const f = await fixture()
  const writer = f.connectServer(f.provider)()
  const action = input(f.alpha)
  const scope = { projectId: f.alpha, runId: action.runId }
  const listWhere = f.storage.listWhere
  f.storage.listWhere = (collection, filters, bounds) => {
    if (
      collection === AGENT_ITEMS_COLLECTION &&
      filters.kind === 'user_message' &&
      filters.seq === 0
    )
      throw Error(privateMarker)
    return listWhere(collection, filters, bounds)
  }
  const receipt = await writer.call(startReviewBatch, action)
  const position = f.core.position()
  const effects = f.db.prepare('SELECT id, status, attempts FROM outbox ORDER BY id').all()
  expect(await writer.call(getReviewBatch, scope)).toEqual({ kind: 'unknown' })
  await expect(writer.call(startReviewBatch, action)).rejects.toMatchObject({
    code: 'unavailable',
    message: 'Review batch status is unavailable',
  })
  f.storage.listWhere = listWhere
  expect(await writer.call(startReviewBatch, action)).toEqual(receipt)
  expect(await writer.call(getReviewBatch, scope)).toEqual({
    kind: 'found',
    receipt,
    phases: ['queued', 'queued'],
  })
  // A verified child with uncertain phase is not the same as an unverified link.
  const session = f.storage.get(AGENT_SESSIONS_COLLECTION, receipt.sessionIds[0])
  if (!session) throw Error('Expected local session')
  f.storage.applyOps([
    {
      op: 'upsert',
      collection: AGENT_SESSIONS_COLLECTION,
      entity: { ...session, status: 'idle', activeTurnId: null, activeTurnStartedAt: null },
    },
  ])
  expect(await writer.call(getReviewBatch, scope)).toEqual({
    kind: 'found',
    receipt,
    phases: ['unavailable', 'queued'],
  })
  expect(await writer.call(startReviewBatch, action)).toEqual(receipt)
  expect(f.core.position()).toBe(position)
  expect(f.db.prepare('SELECT id, status, attempts FROM outbox ORDER BY id').all()).toEqual(effects)
  expect(f.requests).toHaveLength(0)
  expect(f.logger.error).not.toHaveBeenCalled()
})
