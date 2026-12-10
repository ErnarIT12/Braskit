import { PROTOCOL_VERSION } from '@braskit/contracts'
import { randomBytes, randomUUID } from 'node:crypto'
import { get, request } from 'node:http'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, rmdir, stat } from 'node:fs/promises'
import { createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import WebSocket from 'ws'
import { HOME_MARKER_FILE } from './home.ts'
import { startServer, type RunningServer, type StartServerOptions } from './server.ts'
import { preparedHome } from './test-home.ts'
// Preparing a fresh home runs whoami and icacls, which can take much longer under load.
const PROCESS_TEST_TIMEOUT_MS = 30_000
const servers: RunningServer[] = []
const homes: string[] = []
async function temporaryHome() {
  const home = await preparedHome()
  homes.push(home)
  return home
}
async function temporaryFolder() {
  const folder = await mkdtemp(join(tmpdir(), 'braskit-'))
  homes.push(folder)
  return folder
}
async function start(options: Partial<StartServerOptions> = {}) {
  const home = options.home ?? (await temporaryHome())
  const server = await startServer({ version: '0.0.0', ...options, home })
  servers.push(server)
  return server
}
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()))
  // Without retries: on Windows a handle left open by a closed server would make this fail.
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })))
})
test('serves health on loopback', async () => {
  const server = await start()
  expect(server.httpUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
  const response = await fetch(server.httpUrl + '/health')
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({
    ok: true,
    name: 'braskit-server',
    version: '0.0.0',
    protocol: PROTOCOL_VERSION,
  })
})
test('refuses non-loopback hosts', async () => {
  await expect(start({ host: '0.0.0.0' })).rejects.toThrow(
    'Refusing to listen on non-loopback host: 0.0.0.0',
  )
})
test(
  'creates and protects a home that does not exist yet',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async () => {
    // Inside the folder that the cleanup removes, but not created before the start.
    const home = join(await temporaryFolder(), 'home')
    await start({ home })
    if (process.platform === 'win32')
      expect((await stat(join(home, HOME_MARKER_FILE))).isFile()).toBe(true)
    else expect((await stat(home)).mode & 0o077).toBe(0)
  },
)
test('reports a busy port', async () => {
  const server = await start()
  await expect(start({ port: server.port })).rejects.toMatchObject({ code: 'EADDRINUSE' })
})

async function connect(url: string): Promise<WebSocket> {
  const socket = new WebSocket(url)
  return new Promise((resolve, reject) => {
    socket.once('error', reject)
    socket.once('open', () => resolve(socket))
  })
}
function nextMessage(socket: WebSocket): Promise<string> {
  return new Promise((resolve) => socket.once('message', (data) => resolve(data.toString())))
}
function closed(socket: WebSocket): Promise<{ code: number }> {
  return new Promise((resolve) => socket.once('close', (code) => resolve({ code })))
}
const hello = (token?: string, protocol = PROTOCOL_VERSION) =>
  JSON.stringify({ type: 'hello', token, protocol, client: { name: 'test', version: '0' } })
test('answers hello with welcome', async () => {
  const server = await start()
  const socket = await connect(server.wsUrl)
  socket.send(hello(server.token))
  expect(JSON.parse(await nextMessage(socket))).toEqual({
    type: 'welcome',
    session: { id: expect.any(String), scopes: ['read', 'write', 'terminal', 'admin'] },
    protocol: PROTOCOL_VERSION,
    server: { name: 'braskit-server', version: '0.0.0' },
  })
})
test('rejects a v1 hello with 4426 and advertises v2', async () => {
  const server = await start()
  const socket = await connect(server.wsUrl)
  const closing = closed(socket)
  socket.send(hello(server.token, 1))
  expect(JSON.parse(await nextMessage(socket))).toMatchObject({
    type: 'error',
    code: 'protocol_mismatch',
    message: 'Unsupported protocol 1; server supports 2',
    supported: [2],
  })
  expect(await closing).toEqual({ code: 4426 })
})
test('rejects malformed messages with 4400 and keeps serving others', async () => {
  const server = await start()
  const bad = await connect(server.wsUrl)
  const closing = closed(bad)
  bad.send('not json')
  expect(JSON.parse(await nextMessage(bad))).toMatchObject({ code: 'bad_message' })
  expect(await closing).toEqual({ code: 4400 })
  const good = await connect(server.wsUrl)
  good.send(hello(server.token))
  expect(JSON.parse(await nextMessage(good))).toMatchObject({ type: 'welcome' })
})
test('closes silent clients after the hello timeout with 4408', async () => {
  const server = await start({ helloTimeoutMs: 50 })
  expect(await closed(await connect(server.wsUrl))).toEqual({ code: 4408 })
})
test('refuses WebSocket upgrades outside /ws', async () => {
  const server = await start()
  await expect(connect(server.httpUrl.replace('http:', 'ws:') + '/other')).rejects.toThrow(
    'Unexpected server response: 404',
  )
})
test('rejects messages larger than one MiB', async () => {
  const server = await start()
  const socket = await connect(server.wsUrl)
  socket.send(Buffer.alloc(1024 * 1024 + 1))
  expect(await closed(socket)).toEqual({ code: 1009 })
})
test('shares the shutdown promise across repeated calls', async () => {
  const server = await start()
  const socket = await connect(server.wsUrl)
  const disconnected = closed(socket)
  const closing = server.close()
  const repeated = server.close()
  await Promise.allSettled([closing, repeated])
  expect(repeated).toBe(closing)
  await closing
  await disconnected
  expect(server.close()).toBe(closing)
})

async function session(server: RunningServer) {
  const socket = await connect(server.wsUrl)
  const welcome = nextMessage(socket)
  socket.send(hello(server.token))
  expect(JSON.parse(await welcome)).toMatchObject({ type: 'welcome' })
  async function ask(message: object) {
    const reply = nextMessage(socket)
    socket.send(JSON.stringify(message))
    return JSON.parse(await reply) as unknown
  }
  const projects = () => ask({ type: 'subscribe', id: 1, topic: 'projects', params: {} })
  return { socket, ask, projects }
}
const call = (id: number, method: string, input: object) => ({
  type: 'call',
  id,
  method,
  params: { commandId: randomUUID(), input },
})
test('serves the protocol after welcome', async () => {
  const server = await start()
  const client = await session(server)
  expect(await client.projects()).toEqual({
    type: 'snapshot',
    sub: 1,
    seq: 0,
    data: { items: [] },
  })
})
test.each([
  { name: 'a second hello', frame: (token: string) => hello(token) },
  { name: 'a binary frame', frame: () => Buffer.from('{}') },
])('closes a session that sends $name with 4400', async ({ frame }) => {
  const server = await start()
  const client = await session(server)
  const closing = closed(client.socket)
  client.socket.send(frame(server.token))
  expect(await closing).toEqual({ code: 4400 })
})
test('ignores what follows a binary frame', async () => {
  const server = await start()
  const client = await session(server)
  const added = await client.ask(call(1, 'project.add', { path: await temporaryFolder() }))
  expect(added).toMatchObject({ ok: true })
  const { projectId } = (added as { value: { projectId: string } }).value
  const closing = closed(client.socket)
  client.socket.send(Buffer.from('{}'))
  client.socket.send(JSON.stringify(call(2, 'project.remove', { projectId })))
  await closing
  const next = await session(server)
  expect(await next.projects()).toMatchObject({ data: { items: [{ id: projectId }] } })
})
test('closes sessions with 1001 on shutdown', async () => {
  const server = await start()
  const client = await session(server)
  const closing = closed(client.socket)
  await server.close()
  expect(await closing).toEqual({ code: 1001 })
})
// A raw upgrade: a client that never answers the close frame, unlike the WebSocket client.
function silentClient(url: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const upgrade = request(url, {
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
      },
    })
    upgrade.on('upgrade', (_, socket: Socket) => resolve(socket))
    upgrade.on('error', reject)
    upgrade.end()
  })
}
test('terminates a client that does not answer the close within 500 ms', async ({
  onTestFinished,
}) => {
  const server = await start()
  const socket = await silentClient(server.httpUrl + '/ws')
  socket.on('error', () => {})
  const terminate = vi.spyOn(WebSocket.prototype, 'terminate')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  onTestFinished(() => {
    vi.useRealTimers()
    terminate.mockRestore()
    socket.destroy()
  })
  const frame = once(socket, 'data')
  const closing = server.close()
  const [data] = (await frame) as [Buffer]
  expect(data.readUInt8(0)).toBe(0x88)
  expect(data.readUInt16BE(2)).toBe(1001)
  await expect(connect(server.wsUrl)).rejects.toThrow('ECONNREFUSED')
  await vi.advanceTimersByTimeAsync(499)
  expect(terminate).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(terminate).toHaveBeenCalledOnce()
  await closing
  expect(vi.getTimerCount()).toBe(0)
})
test('releases the data directory when the port is busy', async () => {
  const first = await start()
  const home = await temporaryHome()
  await expect(start({ home, port: first.port })).rejects.toMatchObject({ code: 'EADDRINUSE' })
  await expect(stat(join(home, 'server.json'))).rejects.toMatchObject({ code: 'ENOENT' })
  await start({ home })
})
test('releases the data directory when server.json cannot be written', async () => {
  const home = await temporaryHome()
  await mkdir(join(home, 'server.json'))
  await expect(start({ home })).rejects.toMatchObject({ syscall: 'rename' })
  await rmdir(join(home, 'server.json'))
  await start({ home })
})
test('rejects a binary first frame with 4400', async () => {
  const server = await start()
  const socket = await connect(server.wsUrl)
  const closing = closed(socket)
  socket.send(Buffer.from(hello(server.token)))
  expect(JSON.parse(await nextMessage(socket))).toMatchObject({
    type: 'error',
    code: 'bad_message',
  })
  expect(await closing).toEqual({ code: 4400 })
})
test('binds localhost to IPv4 loopback', async () => {
  const server = await start({ host: 'localhost' })
  expect(server.httpUrl).toBe(`http://127.0.0.1:${server.port}`)
  expect(server.wsUrl).toBe(`ws://127.0.0.1:${server.port}/ws`)
  expect((await fetch(server.httpUrl + '/health')).status).toBe(200)
})
async function hasIPv6Loopback(): Promise<boolean> {
  const probe = createServer()
  try {
    probe.listen(0, '::1')
    await once(probe, 'listening')
  } catch (error) {
    if (
      error instanceof Error &&
      'code' in error &&
      ['EADDRNOTAVAIL', 'EAFNOSUPPORT', 'EPROTONOSUPPORT'].includes(String(error.code))
    )
      return false
    throw error
  }
  await new Promise<void>((resolve, reject) =>
    probe.close((error) => (error ? reject(error) : resolve())),
  )
  return true
}
test.skipIf(!(await hasIPv6Loopback()))('uses bracketed IPv6 loopback URLs', async () => {
  const server = await start({ host: '::1' })
  expect(server.httpUrl).toBe(`http://[::1]:${server.port}`)
  expect(server.wsUrl).toBe(`ws://[::1]:${server.port}/ws`)
  expect((await fetch(server.httpUrl + '/health')).status).toBe(200)
})
test.each([
  { token: undefined, code: 4400, error: 'bad_message' },
  { token: 'x'.repeat(43), code: 4401, error: 'unauthorized' },
])('refuses invalid credentials with $code', async ({ token, code, error }) => {
  const server = await start()
  const socket = await connect(server.wsUrl)
  const closing = closed(socket)
  socket.send(hello(token))
  expect(JSON.parse(await nextMessage(socket))).toMatchObject({ code: error })
  expect(await closing).toEqual({ code })
})
test('checks HTTP headers before routing', async () => {
  const server = await start()
  for (const headers of [
    { Host: 'evil.example:' + server.port },
    { Host: '' },
    { Origin: 'http://evil.example' },
  ]) {
    const status = await new Promise<number | undefined>((resolve, reject) =>
      get(server.httpUrl + '/health', { headers, setHost: !('Host' in headers) }, (res) => {
        res.resume()
        resolve(res.statusCode)
      }).on('error', reject),
    )
    expect(status).toBe(403)
  }
})
// A plain HTTP client, because the WebSocket client cannot leave the Host header out.
function upgradeStatus(url: string, host: string | undefined): Promise<number | undefined> {
  return new Promise((resolve, reject) => {
    const upgrade = request(url, {
      setHost: false,
      headers: {
        ...(host !== undefined && { Host: host }),
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
      },
    })
    upgrade.on('upgrade', (response, socket) => {
      socket.destroy()
      resolve(response.statusCode)
    })
    upgrade.on('response', (response) => {
      response.resume()
      resolve(response.statusCode)
    })
    upgrade.on('error', reject)
    upgrade.end()
  })
}
test.for([
  { name: 'a foreign', host: (port: number) => `evil.example:${port}` },
  { name: 'an empty', host: () => '' },
  { name: 'no', host: () => undefined },
])('refuses a WebSocket upgrade with $name Host', async ({ host }) => {
  const server = await start()
  const url = server.httpUrl + '/ws'
  // The control: this request is accepted, so only the Host header decides the next one.
  expect(await upgradeStatus(url, `127.0.0.1:${server.port}`)).toBe(101)
  expect(await upgradeStatus(url, host(server.port))).toBe(403)
})
test('checks origin before upgrading', async () => {
  const server = await start()
  const denied = new WebSocket(server.wsUrl, { origin: 'http://evil.example' })
  expect((await once(denied, 'error'))[0].message).toContain('403')
  const socket = new WebSocket(server.wsUrl, { origin: 'braskit://app' })
  await once(socket, 'open')
  socket.send(hello(server.token))
  expect(JSON.parse(await nextMessage(socket)).type).toBe('welcome')
})
test('keeps the token out of what the server logs', async () => {
  const token = 'tok-'.repeat(12)
  const entries: string[] = []
  const logger = {
    warn: (message: string, details?: object) => entries.push(JSON.stringify([message, details])),
    error: (message: string, details?: object) => entries.push(JSON.stringify([message, details])),
  }
  let failing = false
  const clock = {
    now() {
      if (failing) throw new Error(`The clock stopped for ${token}`)
      return Date.now()
    },
  }
  const server = await start({ token, logger, clock })
  const client = await session(server)
  failing = true
  const reply = await client.ask(call(1, 'project.remove', { projectId: randomUUID() }))
  failing = false
  expect(reply).toMatchObject({ type: 'result', ok: false, error: { code: 'internal' } })
  expect(entries.join('\n')).toContain('The clock stopped for [redacted]')
  expect(entries.join('\n')).not.toContain(token)
})

// Everything the server sends to a socket until it closes.
function collect(socket: WebSocket) {
  const received: unknown[] = []
  socket.on('message', (data) => received.push(JSON.parse(data.toString())))
  return received
}
test('does not run a call that arrives before the handshake', async () => {
  const server = await start()
  const socket = await connect(server.wsUrl)
  const received = collect(socket)
  const closing = closed(socket)
  socket.send(JSON.stringify(call(1, 'project.add', { path: await temporaryFolder() })))
  expect(await closing).toEqual({ code: 4400 })
  expect(received).toMatchObject([{ type: 'error', code: 'bad_message' }])
  // The call was handled, if at all, before this snapshot is taken.
  expect(await (await session(server)).projects()).toMatchObject({ data: { items: [] } })
})
test('does not run a call that follows a hello with the wrong token', async () => {
  const server = await start()
  const socket = await connect(server.wsUrl)
  const received = collect(socket)
  const closing = closed(socket)
  socket.send(hello(randomBytes(32).toString('base64url')))
  socket.send(JSON.stringify(call(1, 'project.add', { path: await temporaryFolder() })))
  expect(await closing).toEqual({ code: 4401 })
  expect(received).toMatchObject([{ type: 'error', code: 'unauthorized' }])
  expect(await (await session(server)).projects()).toMatchObject({ data: { items: [] } })
})
