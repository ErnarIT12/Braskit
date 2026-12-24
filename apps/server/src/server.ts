import { writeServerInfo, removeServerInfo } from './server-info.ts'
import { agentLiveTopic, PROTOCOL_VERSION } from '@braskit/contracts'
import { isAllowedHost, isAllowedOrigin } from './auth/origin.ts'
import { APP_ORIGIN } from '@braskit/contracts'
import { randomUUID } from 'node:crypto'
import { createLaunchToken, tokensEqual } from './auth/token.ts'
import { WebSocketServer, type WebSocket } from 'ws'
import { attachHandshake } from './handshake.ts'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { join } from 'node:path'
import { getRequestListener } from '@hono/node-server'
import {
  ALL_SCOPES,
  WS_CLOSE_BAD_MESSAGE,
  WS_PATH,
  type Clock,
  type Logger,
  type Timers,
} from '@braskit/contracts'
import {
  AGENT_EFFECTS,
  PROJECT_INSPECT_EFFECT,
  agentsModule,
  createEffectWorker,
  createEventCore,
  projectsModule,
  worktreesModule,
} from '@braskit/core'
import { createRpcServer, liveTopic, type RpcConnection } from '@braskit/rpc'
import { createApp } from './http.ts'
import { isLoopbackHost, refuseHost } from './loopback.ts'
import { ensurePrivateDir } from './home.ts'
import { redactToken } from './logger.ts'
import { openStateDatabase, type StateDatabase } from './storage/database.ts'
import { createSqliteStorage } from './storage/sqlite-storage.ts'
import { agentDelivery, recoverPendingDeliveries } from './agents/delivery.ts'
import { reviewBatchMethods } from './agents/review-batch.ts'
import { reviewBatchHistoryMethod } from './agents/review-batch-history.ts'
import { reviewSessionRenameMethod } from './agents/review-session-rename.ts'
import type { AgentProvider } from './agents/provider.ts'
import type { DraftCodingProvider } from './agents/draft-coding-provider.ts'
import { createDraftCodingRuns } from './agents/draft-coding-runs.ts'
import { draftCodingMethods } from './agents/draft-coding-rpc.ts'
import { createParallelDraftCodingPool } from './agents/parallel-draft-coding-pool.ts'
import { createCodingAdmissionHistory } from './agents/coding-admission-history.ts'
import { parallelDraftCodingMethods } from './agents/parallel-draft-coding-rpc.ts'
import { createCodingProjectOverview } from './agents/coding-project-overview.ts'
import { createAgentPreviews } from './agents/preview.ts'
import { createReviewUsage } from './agents/review-usage.ts'
import {
  agentMethods,
  agentTopics,
  reviewUsageMethod,
  projectReviewUsageMethod,
} from './agents/rpc.ts'
import { inspectProjectHandler } from './projects/inspect.ts'
import { projectMethods, projectTopics } from './projects/rpc.ts'
import { worktreeMethods, worktreeTopics } from './worktrees/rpc.ts'

// How long a client has to answer the close frame before its connection is dropped.
const CLOSE_GRACE_MS = 500
const systemClock: Clock = { now: () => Date.now() }
const systemTimers: Timers = {
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
}

function toConnection(socket: WebSocket): RpcConnection {
  let ended = false
  let registered = () => {}
  const retire = () => {
    if (ended) return
    ended = true
    registered()
  }
  socket.on('close', retire)
  socket.on('error', retire)
  return {
    send: (text) => socket.send(text),
    bufferedAmount: () => socket.bufferedAmount,
    isOpen: () => !ended && socket.readyState === socket.OPEN,
    close: (code, reason) => {
      retire()
      socket.close(code, reason)
    },
    onMessage(listener) {
      socket.on('message', (data, isBinary) => {
        // Frames already on their way when the connection started closing are not served.
        if (ended || socket.readyState !== socket.OPEN) return
        if (isBinary) {
          retire()
          socket.close(WS_CLOSE_BAD_MESSAGE, 'Binary frames are not supported')
        } else listener(data.toString())
      })
    },
    onClose(listener) {
      registered = listener
      if (ended) listener()
    },
  }
}

export type StartServerOptions = {
  agentProvider?: AgentProvider
  draftCodingProvider?: DraftCodingProvider
  parallelDraftCodingProviders?: readonly [DraftCodingProvider, DraftCodingProvider]
  secondParallelDraftCodingProviders?: readonly [DraftCodingProvider, DraftCodingProvider]
  allowedOrigins?: string[]
  home: string
  token?: string
  host?: string
  port?: number
  version: string
  helloTimeoutMs?: number
  clock?: Clock
  logger?: Logger
}
export type RunningServer = {
  token: string
  instanceId: string
  port: number
  httpUrl: string
  wsUrl: string
  close(): Promise<void>
}
export async function startServer(options: StartServerOptions): Promise<RunningServer> {
  const { host = '127.0.0.1', home } = options
  if (!isLoopbackHost(host)) throw new Error(refuseHost(host))
  const token = options.token ?? createLaunchToken()
  const clock = options.clock ?? systemClock
  await ensurePrivateDir(home)
  // Holds the data directory: a second server fails here with StateLockedError.
  const state = openStateDatabase(join(home, 'state.sqlite'), { clock })
  try {
    return await serve(options, {
      state,
      token,
      clock,
      // Whatever reaches the log, the token does not.
      ...(options.logger && { logger: redactToken(options.logger, token) }),
    })
  } catch (error) {
    // The lock on the data directory is released, whichever step failed.
    state.close()
    throw error
  }
}

async function serve(
  options: StartServerOptions,
  {
    state,
    token,
    clock,
    logger,
  }: { state: StateDatabase; token: string; clock: Clock; logger?: Logger },
): Promise<RunningServer> {
  const { host = '127.0.0.1', port = 0, version, home } = options
  const address = host === 'localhost' ? '127.0.0.1' : host
  const logging = logger && { logger }
  const storage = createSqliteStorage(state.db)
  const core = createEventCore({
    storage,
    modules: [projectsModule, agentsModule, worktreesModule],
    clock,
    newId: randomUUID,
    ...logging,
  })
  recoverPendingDeliveries(core, storage)
  const previews = createAgentPreviews((sessionId, patch) =>
    rpc.publishLive(agentLiveTopic.name, sessionId, patch),
  )
  const reviewUsage = createReviewUsage({
    storage,
    clock,
    timers: systemTimers,
    isCommitted: () => !state.db.isTransaction,
  })
  const admissionHistory = createCodingAdmissionHistory()
  let codingRevision = {}
  const codingChanged = () => {
    codingRevision = {}
  }
  let parallelRuns: ReturnType<typeof createParallelDraftCodingPool> | undefined
  const codingRuns = createDraftCodingRuns({
    provider: options.draftCodingProvider,
    allowStart: () => !parallelRuns?.occupied(),
    storage,
    clock,
    timers: systemTimers,
    isCommitted: () => !state.db.isTransaction,
    admissionHistory,
  })
  parallelRuns = createParallelDraftCodingPool({
    first: options.parallelDraftCodingProviders,
    second: options.secondParallelDraftCodingProviders,
    solo: options.draftCodingProvider,
    storage,
    clock,
    timers: systemTimers,
    isCommitted: () => !state.db.isTransaction,
    soloOccupied: () =>
      codingRuns.occupied() || (codingRuns.configured() && !codingRuns.canAdmit()),
    newId: randomUUID,
    history: admissionHistory,
    changed: codingChanged,
  })
  const codingOverview = createCodingProjectOverview({
    storage,
    single: codingRuns,
    parallel: parallelRuns,
    isCommitted: () => !state.db.isTransaction,
    maxPairGroups: parallelRuns.groupLimit(),
    activityRevision: () => codingRevision,
  })
  const worker = createEffectWorker({
    core,
    storage,
    handlers: {
      [PROJECT_INSPECT_EFFECT]: inspectProjectHandler,
      [AGENT_EFFECTS.deliver]: agentDelivery(
        core,
        storage,
        options.agentProvider,
        clock,
        previews,
        reviewUsage,
      ),
    },
    clock,
    timers: systemTimers,
    ...logging,
  })
  const rpc = createRpcServer({
    methods: [
      ...projectMethods(core),
      ...agentMethods(core, storage, options.agentProvider),
      reviewSessionRenameMethod(core, () => !state.db.isTransaction),
      ...draftCodingMethods(codingRuns, codingChanged),
      ...parallelDraftCodingMethods(parallelRuns),
      codingOverview.method,
      ...reviewBatchMethods(core, storage, options.agentProvider),
      reviewBatchHistoryMethod(state.db, storage),
      reviewUsageMethod(reviewUsage),
      projectReviewUsageMethod(reviewUsage),
      ...worktreeMethods(core, storage),
    ],
    topics: [
      ...projectTopics(storage),
      ...agentTopics(storage),
      ...worktreeTopics(storage),
      liveTopic(agentLiveTopic, {
        key: ({ sessionId }) => sessionId,
        snapshot: ({ sessionId }) => previews.snapshot(sessionId),
      }),
    ],
    position: () => core.position(),
    ...logging,
  })
  // Isolated listeners: a client that cannot be served must not keep the queue
  // from seeing the new work.
  const stopCodingOverview = core.onCommit(codingOverview.committed)
  const stopCodingRuns = core.onCommit(codingRuns.committed)
  const stopParallelRuns = core.onCommit(parallelRuns.committed)
  core.onCommit(({ position, ops }) => rpc.publish({ position, ops }))
  core.onCommit(({ ops }) => previews.committed(ops))
  const stopReviewUsage = core.onCommit(reviewUsage.committed)
  core.onCommit(() => worker.wake())

  const listener = getRequestListener(createApp(version).fetch)
  let boundPort = 0
  let closing: Promise<void> | undefined
  const origins = [APP_ORIGIN, ...(options.allowedOrigins ?? [])]
  function permitted(headers: import('node:http').IncomingHttpHeaders) {
    return isAllowedHost(headers.host, boundPort) && isAllowedOrigin(headers.origin, origins)
  }
  const server = createServer({ requireHostHeader: false }, (req, res) => {
    if (!permitted(req.headers)) {
      res.writeHead(403).end()
      return
    }
    void listener(req, res)
  })
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 })
  const instanceId = randomUUID()
  attachHandshake(wss, {
    verifyToken: (value) =>
      tokensEqual(token, value) ? { id: randomUUID(), scopes: ALL_SCOPES } : null,
    onSession: (socket, session) => rpc.connect(toConnection(socket), session),
    version,
    helloTimeoutMs: options.helloTimeoutMs ?? 5000,
  })
  server.on('upgrade', (request, socket, head) => {
    // A connection that was open before the shutdown can still ask for an upgrade.
    if (closing) {
      socket.destroy()
      return
    }
    if (!permitted(request.headers)) {
      socket.on('error', () => socket.destroy())
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
      return
    }
    if (request.url?.split('?')[0] !== WS_PATH) {
      socket.on('error', () => socket.destroy())
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
      return
    }
    wss.handleUpgrade(request, socket, head, (client) => wss.emit('connection', client, request))
  })

  async function shutdown() {
    codingOverview.close()
    stopCodingOverview()
    codingRuns.close()
    parallelRuns?.close()
    stopCodingRuns()
    stopParallelRuns()
    reviewUsage.close()
    stopReviewUsage()
    // Every step runs, and the first failure is the one reported.
    let failure: { error: unknown } | undefined
    try {
      // Stops listening at once; the promise settles when the last connection is gone.
      const stopped = new Promise<void>((resolve, reject) => {
        if (!server.listening) resolve()
        else server.close((error) => (error ? reject(error) : resolve()))
      })
      server.closeAllConnections()
      await worker.stop()
      previews.close()
      const drained = new Promise<void>((resolve, reject) =>
        wss.close((error) => (error ? reject(error) : resolve())),
      )
      for (const client of wss.clients) client.close(1001, 'Server is shutting down')
      const deadline = setTimeout(() => {
        for (const client of wss.clients) client.terminate()
      }, CLOSE_GRACE_MS)
      try {
        const results = await Promise.allSettled([drained, stopped])
        for (const result of results)
          if (result.status === 'rejected') failure ??= { error: result.reason }
      } finally {
        clearTimeout(deadline)
      }
    } catch (error) {
      failure ??= { error }
    }
    try {
      state.close()
    } catch (error) {
      failure ??= { error }
    }
    try {
      await removeServerInfo(home, instanceId)
    } catch (error) {
      failure ??= { error }
    }
    if (failure) throw failure.error
  }
  function close() {
    return (closing ??= shutdown())
  }

  try {
    server.listen(port, address)
    await once(server, 'listening')
    const bound = server.address()
    if (!bound || typeof bound === 'string') throw new Error('Missing server address')
    boundPort = bound.port
    origins.push('http://localhost:' + boundPort, 'http://127.0.0.1:' + boundPort)
    if (address === '::1') origins.push('http://[::1]:' + boundPort)
    const authority = `${address === '::1' ? '[::1]' : address}:${boundPort}`
    const httpUrl = 'http://' + authority,
      wsUrl = 'ws://' + authority + WS_PATH
    await writeServerInfo(home, {
      version: 1,
      instanceId,
      token,
      httpUrl,
      wsUrl,
      pid: process.pid,
      port: boundPort,
      protocol: PROTOCOL_VERSION,
      serverVersion: version,
      startedAt: new Date(clock.now()).toISOString(),
    })
    // Last: writes off the effects a previous process left running, then starts the queue.
    worker.start()
    return { token, instanceId, port: boundPort, httpUrl, wsUrl, close }
  } catch (error) {
    // The failure that stopped the start is the one to report.
    await close().catch((cause) => logger?.error('Cleanup after a failed start failed', { cause }))
    throw error
  }
}
