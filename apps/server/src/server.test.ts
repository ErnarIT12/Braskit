import { randomBytes } from 'node:crypto'
import { get, request } from 'node:http'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { afterEach, expect, test } from 'vitest'
import WebSocket from 'ws'
import { startServer, type RunningServer, type StartServerOptions } from './server.ts'
const servers: RunningServer[] = []
async function start(options: Partial<StartServerOptions> = {}) {
  const server = await startServer({ version: '0.0.0', ...options })
  servers.push(server)
  return server
}
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()))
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
    protocol: 1,
  })
})
test('refuses non-loopback hosts', async () => {
  await expect(start({ host: '0.0.0.0' })).rejects.toThrow(
    'Refusing to listen on non-loopback host: 0.0.0.0',
  )
})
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
const hello = (token?: string, protocol = 1) =>
  JSON.stringify({ type: 'hello', token, protocol, client: { name: 'test', version: '0' } })
test('answers hello with welcome', async () => {
  const server = await start()
  const socket = await connect(server.wsUrl)
  socket.send(hello(server.token))
  expect(JSON.parse(await nextMessage(socket))).toEqual({
    type: 'welcome',
    session: { id: expect.any(String), scopes: ['read', 'write', 'terminal', 'admin'] },
    protocol: 1,
    server: { name: 'braskit-server', version: '0.0.0' },
  })
})
test('rejects another protocol version with 4426', async () => {
  const server = await start()
  const socket = await connect(server.wsUrl)
  const closing = closed(socket)
  socket.send(hello(server.token, 2))
  expect(JSON.parse(await nextMessage(socket))).toMatchObject({
    type: 'error',
    code: 'protocol_mismatch',
    supported: [1],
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

test('ignores messages after welcome and keeps the socket open', async () => {
  const server = await start()
  const socket = await connect(server.wsUrl)
  socket.send(hello(server.token))
  expect(JSON.parse(await nextMessage(socket))).toMatchObject({ type: 'welcome' })
  const replies: unknown[] = []
  socket.on('message', (message) => replies.push(message))
  socket.send(hello(server.token, 2))
  const pong = once(socket, 'pong')
  socket.ping()
  await pong
  expect(replies).toHaveLength(0)
  expect(socket.readyState).toBe(WebSocket.OPEN)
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
