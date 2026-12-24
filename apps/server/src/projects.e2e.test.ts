import { randomUUID } from 'node:crypto'
import { EventEmitter, on, once } from 'node:events'
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  PROTOCOL_VERSION,
  addProject,
  agentSessionsTopic,
  agentTranscriptTopic,
  createAgentSession,
  listAgentHistory,
  sendAgentMessage,
  parseServerInfo,
  projectsTopic,
  removeProject,
  retryAgentTurn,
  renameProject,
  renameReviewSession,
  renameAgentSession,
  type AgentSession,
  type AgentItem,
  type CollectionDelta,
  type Project,
} from '@braskit/contracts'
import { createEventCore, projectsModule } from '@braskit/core'
import { createRpcClient, type RpcClient } from '@braskit/rpc'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import WebSocket from 'ws'
import type { AgentProvider } from './agents/provider.ts'
import { inspectProjectHandler } from './projects/inspect.ts'
import { startServer, type RunningServer } from './server.ts'
import { StateLockedError, openStateDatabase } from './storage/database.ts'
import { createSqliteStorage } from './storage/sqlite-storage.ts'
import { preparedHome } from './test-home.ts'

let root: string
let home: string
let server: RunningServer
const clients: RpcClient[] = []
const sockets: WebSocket[] = []

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'braskit-')))
  home = await preparedHome(root)
  server = await startServer({ home, version: '0' })
})
afterEach(async () => {
  for (const client of clients.splice(0)) client.dispose()
  for (const socket of sockets.splice(0)) socket.terminate()
  await server.close()
  await rm(root, { recursive: true, force: true })
})

async function folder(name = 'My project') {
  const path = join(root, name)
  await mkdir(path)
  return path
}

// An authenticated socket; the RPC client attaches to it as the web client would.
async function open(client: RpcClient) {
  const socket = new WebSocket(server.wsUrl)
  sockets.push(socket)
  await once(socket, 'open')
  const welcome = once(socket, 'message')
  socket.send(
    JSON.stringify({
      type: 'hello',
      protocol: PROTOCOL_VERSION,
      token: server.token,
      client: { name: 'test', version: '0' },
    }),
  )
  expect(JSON.parse(String((await welcome)[0]))).toMatchObject({ type: 'welcome' })
  const link = { deaf: false, socket }
  socket.on('message', (data) => {
    if (!link.deaf) client.receive(data.toString())
  })
  client.attach({ send: (text) => socket.send(text) })
  return link
}

async function connect() {
  const client = createRpcClient({
    timers: {
      setTimeout: (callback, ms) => setTimeout(callback, ms),
      clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
    },
  })
  clients.push(client)
  return { client, link: await open(client) }
}

// What a subscription to the projects receives, in order.
async function watch(client: RpcClient) {
  const events = new EventEmitter()
  const received = on(events, 'message')
  const next = async () => ((await received.next()).value as [unknown])[0]
  client.subscribe(
    projectsTopic,
    {},
    {
      snapshot: ({ items }) => events.emit('message', { items }),
      delta: (delta: CollectionDelta<Project>) => events.emit('message', delta),
      resumed: (from) => events.emit('message', { resumed: from }),
    },
  )
  const snapshot = (await next()) as { items: Project[] }
  const delta = async () => (await next()) as CollectionDelta<Project>
  return { snapshot, next, delta }
}

const command = <I>(input: I, commandId: string = randomUUID()) => ({ commandId, input })
const rejected = (reason: string) => ({ code: 'rejected', data: { reason } })

test('adds a folder, then reports what the inspection found', async () => {
  const path = await folder()
  await mkdir(join(path, '.git'))
  const { client } = await connect()
  const projects = await watch(client)
  expect(projects.snapshot).toEqual({ items: [] })
  const ack = await client.call(addProject, command({ path }))
  expect(ack).toEqual({ position: 2, projectId: expect.any(String) })
  expect(await projects.delta()).toMatchObject({
    upsert: [{ id: ack.projectId, name: 'My project', path, inspection: { status: 'pending' } }],
    remove: [],
  })
  expect(await projects.delta()).toMatchObject({
    upsert: [{ id: ack.projectId, inspection: { status: 'ok', isGitRepo: true } }],
  })
})

test('does not add the same folder under another spelling', async () => {
  const path = await folder()
  const { client } = await connect()
  await client.call(addProject, command({ path }))
  const spellings = [path + '/']
  if (process.platform === 'win32')
    spellings.push(path.toUpperCase(), path.toLowerCase().replaceAll('\\', '/') + '/')
  for (const spelling of spellings)
    await expect(client.call(addProject, command({ path: spelling }))).rejects.toMatchObject(
      rejected('project_path_exists'),
    )
})

test('sends renames and removals to subscribers', async () => {
  const path = await folder()
  const { client } = await connect()
  const projects = await watch(client)
  const { projectId } = await client.call(addProject, command({ path }))
  await projects.delta()
  await projects.delta()
  await client.call(renameProject, command({ projectId, name: 'Renamed' }))
  expect(await projects.delta()).toMatchObject({ upsert: [{ id: projectId, name: 'Renamed' }] })
  await client.call(removeProject, command({ projectId }))
  expect(await projects.delta()).toEqual({ upsert: [], remove: [projectId] })
  await expect(client.call(removeProject, command({ projectId }))).rejects.toMatchObject(
    rejected('project_not_found'),
  )
})

test('answers a repeated command with the first outcome after the folder is gone', async () => {
  const path = await folder()
  const { client } = await connect()
  const request = command({ path }, randomUUID())
  const first = await client.call(addProject, request)
  await rm(path, { recursive: true })
  expect(await client.call(addProject, request)).toEqual(first)
  expect((await watch(client)).snapshot.items.map((project) => project.id)).toEqual([
    first.projectId,
  ])
})

test('applies a command once when the connection drops before the result', async () => {
  const path = await folder()
  const { client, link } = await connect()
  const projects = await watch(client)
  const observer = await watch((await connect()).client)
  // The server gets the command, but nothing it sends back arrives.
  link.deaf = true
  const result = client.call(addProject, command({ path }))
  const added = await observer.delta()
  const inspected = await observer.delta()
  client.detach()
  link.socket.terminate()
  await open(client)
  expect(await projects.next()).toEqual({ resumed: 0 })
  expect(await projects.delta()).toEqual(added)
  expect(await projects.delta()).toEqual(inspected)
  expect(await result).toEqual({ position: 2, projectId: added.upsert[0]?.id })
  expect((await watch((await connect()).client)).snapshot.items).toHaveLength(1)
})

async function restart(agentProvider?: AgentProvider) {
  await server.close()
  server = await startServer({ home, version: '0', ...(agentProvider && { agentProvider }) })
}

test('keeps projects and command outcomes across a restart', async () => {
  const path = await folder()
  const request = command({ path }, randomUUID())
  const before = await connect()
  const projects = await watch(before.client)
  const ack = await before.client.call(addProject, request)
  await projects.delta()
  const [inspected] = (await projects.delta()).upsert
  await restart()
  const after = await connect()
  expect((await watch(after.client)).snapshot).toEqual({ items: [inspected] })
  expect(await after.client.call(addProject, request)).toEqual(ack)
})

test('writes off an inspection that a previous process left running', async () => {
  const path = await folder()
  await server.close()
  // What a process that died during an inspection leaves behind: a claimed outbox row.
  const state = openStateDatabase(join(home, 'state.sqlite'))
  const storage = createSqliteStorage(state.db)
  const core = createEventCore({
    storage,
    modules: [projectsModule],
    clock: { now: () => Date.now() },
    newId: randomUUID,
  })
  core.execute({
    id: randomUUID(),
    type: 'project.add',
    payload: { path, pathKey: path, name: 'Interrupted' },
    actor: { kind: 'user', id: 'test' },
  })
  expect(storage.claimEffects({ now: Date.now(), limit: 1 })).toHaveLength(1)
  state.close()
  const run = vi.spyOn(inspectProjectHandler, 'run')
  try {
    server = await startServer({ home, version: '0' })
    const { client } = await connect()
    expect((await watch(client)).snapshot.items).toMatchObject([
      { inspection: { status: 'error', message: 'Inspection was interrupted' } },
    ])
    expect(run).not.toHaveBeenCalled()
  } finally {
    run.mockRestore()
  }
})

test('refuses a second server on the same data directory', async () => {
  await expect(startServer({ home, version: '0' })).rejects.toBeInstanceOf(StateLockedError)
  const info = parseServerInfo(await readFile(join(home, 'server.json'), 'utf8'))
  expect(info?.instanceId).toBe(server.instanceId)
  const { client } = await connect()
  expect((await watch(client)).snapshot).toEqual({ items: [] })
})

test('waits for a running inspection before it releases the database', async () => {
  const path = await folder()
  const inspect = inspectProjectHandler.run.bind(inspectProjectHandler)
  const entered = Promise.withResolvers<void>()
  const cancelled = Promise.withResolvers<void>()
  const gate = Promise.withResolvers<void>()
  const order: string[] = []
  let cancelledWhenResumed: boolean | undefined
  const run = vi
    .spyOn(inspectProjectHandler, 'run')
    .mockImplementationOnce(async (payload, context) => {
      context.cancel.onCancel(() => cancelled.resolve())
      entered.resolve()
      await gate.promise
      cancelledWhenResumed = context.cancel.cancelled
      order.push('inspection finished')
      return inspect(payload, context)
    })
  try {
    const { client } = await connect()
    await client.call(addProject, command({ path }))
    await entered.promise
    const closing = server.close().then(() => order.push('server closed'))
    // The server asked the inspection to stop and now waits for it.
    await cancelled.promise
    gate.resolve()
    await closing
    expect(order).toEqual(['inspection finished', 'server closed'])
    expect(cancelledWhenResumed).toBe(true)

    server = await startServer({ home, version: '0' })
    const after = await connect()
    // The outcome reached the database before it closed: nothing is left to write off.
    expect((await watch(after.client)).snapshot.items).toMatchObject([
      { inspection: { status: 'ok' } },
    ])
    expect(run).toHaveBeenCalledTimes(1)
  } finally {
    gate.resolve()
    run.mockRestore()
  }
})

async function agentProject(provider?: AgentProvider) {
  if (provider) await restart(provider)
  const path = await folder()
  const { client } = await connect()
  const projects = await watch(client)
  const { projectId } = await client.call(addProject, command({ path }))
  await projects.delta()
  expect(await projects.delta()).toMatchObject({ upsert: [{ inspection: { status: 'ok' } }] })
  return { client, projectId, path }
}

function prompt(sessionId: string) {
  return command({
    sessionId,
    messageId: randomUUID(),
    text: 'Read this project',
    mode: 'turn' as const,
  })
}

test('rejects an unavailable agent rather than creating a simulated session', async () => {
  const { client, projectId } = await agentProject()
  await expect(
    client.call(createAgentSession, command({ projectId, provider: 'codex' })),
  ).rejects.toMatchObject(rejected('provider_unknown'))
})

test('runs a read-only agent and persists its transcript once', async () => {
  const reply = Promise.withResolvers<string>()
  const run = vi.fn<AgentProvider['run']>(() => reply.promise)
  const { client, projectId, path } = await agentProject({ id: 'replay', run })
  const input = { projectId, provider: 'replay' }
  await expect(
    client.call(createAgentSession, command({ ...input, permissionMode: 'unsafe' })),
  ).rejects.toMatchObject(rejected('mode_unsupported'))
  const create = command({ ...input, cwd: '/not-the-project' })
  const ack = await client.call(createAgentSession, create)
  expect(await client.call(createAgentSession, create)).toEqual(ack)
  const { sessionId } = ack
  const running = Promise.withResolvers<void>()
  const completed = Promise.withResolvers<void>()
  const statuses: string[] = []
  const transcript = new Map<string, AgentItem>()
  client.subscribe(
    agentSessionsTopic,
    {},
    {
      snapshot: ({ items }) => statuses.push(...items.map((item) => item.status)),
      delta: ({ upsert }) => {
        for (const item of upsert) {
          statuses.push(item.status)
          if (item.status === 'running') running.resolve()
        }
      },
    },
  )
  client.subscribe(
    agentTranscriptTopic,
    { sessionId },
    {
      snapshot: ({ items }) => items.forEach((item) => transcript.set(item.id, item)),
      delta: ({ upsert }) => {
        for (const item of upsert) {
          transcript.set(item.id, item)
          if (item.kind === 'turn_end') completed.resolve()
        }
      },
    },
  )
  const request = prompt(sessionId)
  const receipt = await client.call(sendAgentMessage, request)
  await running.promise
  try {
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ cwd: path, sessionId }))
    expect(await client.call(sendAgentMessage, request)).toEqual(receipt)
    await expect(client.call(sendAgentMessage, prompt(sessionId))).rejects.toMatchObject(
      rejected('session_busy'),
    )
  } finally {
    reply.resolve('An inspected project')
  }
  await completed.promise
  expect(run).toHaveBeenCalledTimes(1)
  expect(statuses).toEqual(['idle', 'starting', 'running', 'idle'])
  expect([...transcript.values()]).toMatchObject([
    { kind: 'user_message', delivery: 'accepted', seq: 0 },
    { kind: 'assistant_text', text: 'An inspected project', seq: 1 },
    { kind: 'turn_end', outcome: 'success', seq: 2 },
  ])
  await restart()
  const after = (await connect()).client
  expect(await after.call(sendAgentMessage, request)).toEqual(receipt)
  const history = { sessionId, beforeSeq: 2, limit: 1 }
  expect(await after.call(listAgentHistory, history)).toMatchObject({
    items: [{ kind: 'assistant_text', seq: 1 }],
    hasMore: true,
  })
  expect(await after.call(listAgentHistory, { ...history, sessionId: randomUUID() })).toEqual({
    items: [],
    hasMore: false,
  })
})

test('an agent failure closes the turn without a retry or raw error', async () => {
  const run = vi.fn<AgentProvider['run']>().mockRejectedValue(new Error('private details'))
  const { client, projectId } = await agentProject({ id: 'replay', run })
  const { sessionId } = await client.call(
    createAgentSession,
    command({ projectId, provider: 'replay' }),
  )
  const ended = Promise.withResolvers<AgentItem>()
  client.subscribe(
    agentTranscriptTopic,
    { sessionId },
    {
      snapshot: () => {},
      delta: ({ upsert }) => {
        for (const item of upsert) if (item.kind === 'turn_end') ended.resolve(item)
      },
    },
  )
  await client.call(sendAgentMessage, prompt(sessionId))
  const result = await ended.promise
  expect(result).toMatchObject({
    outcome: 'failed',
    error: { code: 'agent_failed', message: 'Agent turn failed.' },
  })
  expect(JSON.stringify(result)).not.toContain('private details')
  expect(run).toHaveBeenCalledTimes(1)
  if (!result.turnId) throw new Error('Expected a failed turn')
  await expect(
    client.call(retryAgentTurn, command({ sessionId, turnId: result.turnId })),
  ).rejects.toMatchObject(rejected('provider_unknown'))
  await client.call(removeProject, command({ projectId }))
  await expect(client.call(sendAgentMessage, prompt(sessionId))).rejects.toMatchObject(
    rejected('project_not_found'),
  )
})

test('retries one current failed tool-free review, preserves the original, and blocks duplicates', async () => {
  const reply = Promise.withResolvers<string>()
  const run = vi
    .fn<AgentProvider['run']>()
    .mockRejectedValueOnce(new Error('private details'))
    .mockImplementationOnce(() => reply.promise)
  const { client, projectId } = await agentProject({ id: 'openai-review', run })
  const { sessionId } = await client.call(
    createAgentSession,
    command({ projectId, provider: 'openai-review' }),
  )
  const first = Promise.withResolvers<string>()
  const success = Promise.withResolvers<void>()
  client.subscribe(
    agentTranscriptTopic,
    { sessionId },
    {
      snapshot: () => {},
      delta: ({ upsert }) => {
        for (const item of upsert) {
          if (item.kind !== 'turn_end' || !item.turnId) continue
          if (item.outcome === 'failed') first.resolve(item.turnId)
          if (item.outcome === 'success') success.resolve()
        }
      },
    },
  )
  const request = prompt(sessionId)
  await client.call(sendAgentMessage, request)
  const turnId = await first.promise
  expect(run).toHaveBeenCalledTimes(1)
  await expect(
    client.call(retryAgentTurn, command({ sessionId, turnId: randomUUID() })),
  ).rejects.toMatchObject(rejected('turn_not_retryable'))

  const retry = command({ sessionId, turnId })
  try {
    const receipt = await client.call(retryAgentTurn, retry)
    expect(receipt.messageId).not.toBe(request.input.messageId)
    expect(await client.call(retryAgentTurn, retry)).toEqual(receipt)
    await expect(client.call(retryAgentTurn, command(retry.input))).rejects.toMatchObject(
      rejected('session_busy'),
    )
  } finally {
    reply.resolve('Repeated review')
  }
  await success.promise
  expect(run).toHaveBeenCalledTimes(2)
  const attempt = run.mock.calls[1]![0]
  expect(attempt).toMatchObject({ sessionId, text: request.input.text })
  expect(attempt.turnId).not.toBe(turnId)
  await expect(client.call(retryAgentTurn, command(retry.input))).rejects.toMatchObject(
    rejected('turn_not_retryable'),
  )
  await restart()
  const after = (await connect()).client
  const { items } = await after.call(listAgentHistory, { sessionId, beforeSeq: 99, limit: 30 })
  expect(items).toMatchObject([
    { kind: 'user_message', turnId, text: request.input.text },
    { kind: 'turn_end', turnId, outcome: 'failed' },
    {
      kind: 'user_message',
      turnId: attempt.turnId,
      retryOfTurnId: turnId,
      text: request.input.text,
    },
    { kind: 'assistant_text', turnId: attempt.turnId, text: 'Repeated review' },
    { kind: 'turn_end', turnId: attempt.turnId, outcome: 'success' },
  ])
})

test('renames an existing Review session across restart without contacting its provider or exposing generic rename', async () => {
  const run = vi.fn<AgentProvider['run']>(async () => {
    throw Error('Unexpected provider call')
  })
  const { client, projectId } = await agentProject({ id: 'openai-review', run })
  const { sessionId } = await client.call(
    createAgentSession,
    command({ projectId, provider: 'openai-review', title: 'Original' }),
  )
  const request = {
    projectId,
    sessionId,
    expectedTitle: 'Original',
    expectedTitleRevision: 0,
    title: 'Named Review',
  }
  const first = await client.call(renameReviewSession, request)
  expect(first).toMatchObject({
    projectId,
    sessionId,
    title: 'Named Review',
    position: expect.any(Number),
  })
  await expect(client.call(renameReviewSession, request)).rejects.toMatchObject(
    rejected('title_conflict'),
  )
  await expect(
    client.call(renameAgentSession, command({ sessionId, title: 'Bypass' })),
  ).rejects.toMatchObject({ code: 'unknown_method' })
  const historyBefore = await client.call(listAgentHistory, {
    sessionId,
    beforeSeq: 200,
    limit: 200,
  })
  expect(historyBefore.items).toEqual([])
  expect(run).not.toHaveBeenCalled()
  await restart()
  const { client: after } = await connect()
  const snapshot = Promise.withResolvers<readonly AgentSession[]>()
  const off = after.subscribe(
    agentSessionsTopic,
    {},
    { snapshot: (value) => snapshot.resolve(value.items), delta: () => {} },
  )
  try {
    const rows = await snapshot.promise
    expect(rows.find((row) => row.id === sessionId)).toMatchObject({
      title: 'Named Review',
      titleRevision: first.position,
    })
    const next = await after.call(renameReviewSession, {
      projectId,
      sessionId,
      expectedTitle: 'Named Review',
      expectedTitleRevision: first.position,
      title: 'After restart',
    })
    expect(next.position).toBeGreaterThan(first.position)
    expect(
      (await after.call(listAgentHistory, { sessionId, beforeSeq: 200, limit: 200 })).items,
    ).toEqual([])
    expect(run).not.toHaveBeenCalled()
  } finally {
    off()
  }
})
