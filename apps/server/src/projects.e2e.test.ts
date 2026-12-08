import { randomUUID } from 'node:crypto'
import { EventEmitter, on, once } from 'node:events'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  PROTOCOL_VERSION,
  addProject,
  projectsTopic,
  removeProject,
  renameProject,
  type CollectionDelta,
  type Project,
} from '@braskit/contracts'
import { createRpcClient, type RpcClient } from '@braskit/rpc'
import { afterEach, beforeEach, expect, test } from 'vitest'
import WebSocket from 'ws'
import { startServer, type RunningServer } from './server.ts'

let root: string
let home: string
let server: RunningServer
const clients: RpcClient[] = []
const sockets: WebSocket[] = []

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'braskit-')))
  home = join(root, 'home')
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
