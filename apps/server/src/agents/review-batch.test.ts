import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  AGENT_SESSIONS_COLLECTION,
  getReviewBatch,
  getReviewBatchSupport,
  MAX_REVIEW_BATCH_TEXT,
  startReviewBatch,
  type Scope,
  type Timers,
} from '@braskit/contracts'
import {
  AGENT_EFFECTS,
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
import { createSqliteStorage } from '../storage/sqlite-storage.ts'
import { agentDelivery, recoverPendingDeliveries } from './delivery.ts'
import { createAgentPreviews } from './preview.ts'
import type { AgentProvider } from './provider.ts'
import { reviewBatchMethods } from './review-batch.ts'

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
      methods: reviewBatchMethods(commandPort, storage, selected),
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
  expect(await after.call(startReviewBatch, action)).toEqual(receipt)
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
