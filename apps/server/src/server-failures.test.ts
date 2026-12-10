import { randomUUID } from 'node:crypto'
import { on, once } from 'node:events'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PROTOCOL_VERSION } from '@braskit/contracts'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import WebSocket, { WebSocketServer } from 'ws'
import { startServer, type RunningServer } from './server.ts'
import { preparedHome } from './test-home.ts'

// What the tests make fail inside the RPC server, which the server composes but does not own.
const failures = vi.hoisted(() => ({ publish: 0, create: false }))
vi.mock('@braskit/rpc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@braskit/rpc')>()
  return {
    ...actual,
    createRpcServer(options: Parameters<typeof actual.createRpcServer>[0]) {
      if (failures.create) throw new Error('Injected setup failure')
      const server = actual.createRpcServer(options)
      return {
        ...server,
        publish(batch: Parameters<typeof server.publish>[0]) {
          if (failures.publish > 0) {
            failures.publish--
            throw new Error('Injected publish failure')
          }
          server.publish(batch)
        },
      }
    },
  }
})

let root: string
let home: string
let server: RunningServer | undefined
const sockets: WebSocket[] = []
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'braskit-'))
  home = await preparedHome(root)
})
afterEach(async () => {
  failures.publish = 0
  failures.create = false
  for (const socket of sockets.splice(0)) socket.terminate()
  await server?.close()
  server = undefined
  await rm(root, { recursive: true, force: true })
})

// An authenticated socket and the messages the server sends to it, in order.
async function session(running: RunningServer) {
  const socket = new WebSocket(running.wsUrl)
  sockets.push(socket)
  const messages = on(socket, 'message')
  const next = async () => JSON.parse(String(((await messages.next()).value as [Buffer])[0]))
  await once(socket, 'open')
  socket.send(
    JSON.stringify({
      type: 'hello',
      protocol: PROTOCOL_VERSION,
      token: running.token,
      client: { name: 'test', version: '0' },
    }),
  )
  expect(await next()).toMatchObject({ type: 'welcome' })
  return { socket, next }
}

test('runs the queued effect when publishing the commit fails', async () => {
  server = await startServer({ home, version: '0' })
  const client = await session(server)
  client.socket.send(JSON.stringify({ type: 'subscribe', id: 1, topic: 'projects', params: {} }))
  expect(await client.next()).toMatchObject({ type: 'snapshot', data: { items: [] } })
  // The commit of project.add cannot be published, so no delta describes it.
  failures.publish = 1
  client.socket.send(
    JSON.stringify({
      type: 'call',
      id: 2,
      method: 'project.add',
      params: { commandId: randomUUID(), input: { path: root } },
    }),
  )
  expect(await client.next()).toMatchObject({ type: 'result', id: 2, ok: true })
  // The inspection still ran: its result is the next thing the client hears.
  expect(await client.next()).toMatchObject({
    type: 'delta',
    data: { upsert: [{ inspection: { status: 'ok' } }] },
  })
})

test('releases the state database when a step after opening it fails', async () => {
  failures.create = true
  await expect(startServer({ home, version: '0' })).rejects.toThrow('Injected setup failure')
  failures.create = false
  // A database that stayed open would keep its lock for the rest of the process.
  server = await startServer({ home, version: '0' })
})

test('removes server.json and the lock when the shutdown fails', async () => {
  server = await startServer({ home, version: '0' })
  const close = vi.spyOn(WebSocketServer.prototype, 'close').mockImplementationOnce((callback) => {
    callback?.(new Error('Injected close failure'))
  })
  await expect(server.close()).rejects.toThrow('Injected close failure')
  close.mockRestore()
  server = undefined
  await expect(stat(join(home, 'server.json'))).rejects.toMatchObject({ code: 'ENOENT' })
  server = await startServer({ home, version: '0' })
})
