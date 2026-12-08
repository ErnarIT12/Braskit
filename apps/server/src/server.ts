import { writeServerInfo, removeServerInfo } from './server-info.ts'
import { PROTOCOL_VERSION } from '@braskit/contracts'
import { isAllowedHost, isAllowedOrigin } from './auth/origin.ts'
import { APP_ORIGIN } from '@braskit/contracts'
import { randomUUID } from 'node:crypto'
import { createLaunchToken, tokensEqual } from './auth/token.ts'
import { WebSocketServer } from 'ws'
import { attachHandshake } from './handshake.ts'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { getRequestListener } from '@hono/node-server'
import { ALL_SCOPES, WS_PATH } from '@braskit/contracts'
import { createApp } from './http.ts'
import { isLoopbackHost, refuseHost } from './loopback.ts'

export type StartServerOptions = {
  allowedOrigins?: string[]
  home?: string
  token?: string
  host?: string
  port?: number
  version: string
  helloTimeoutMs?: number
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
  const { host = '127.0.0.1', port = 0, version } = options
  if (!isLoopbackHost(host)) throw new Error(refuseHost(host))
  const address = host === 'localhost' ? '127.0.0.1' : host
  const listener = getRequestListener(createApp(version).fetch)
  let boundPort = 0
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
  const token = options.token ?? createLaunchToken()
  const instanceId = randomUUID()
  attachHandshake(wss, {
    verifyToken: (value) =>
      tokensEqual(token, value) ? { id: randomUUID(), scopes: ALL_SCOPES } : null,
    onSession: () => {},
    version,
    helloTimeoutMs: options.helloTimeoutMs ?? 5000,
  })
  server.on('upgrade', (request, socket, head) => {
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
  try {
    server.listen(port, address)
    await once(server, 'listening')
  } catch (error) {
    await new Promise<void>((resolve) => wss.close(() => resolve()))
    throw error
  }
  const bound = server.address()
  if (!bound || typeof bound === 'string') throw new Error('Missing server address')
  boundPort = bound.port
  origins.push('http://localhost:' + boundPort, 'http://127.0.0.1:' + boundPort)
  if (address === '::1') origins.push('http://[::1]:' + boundPort)
  let closing: Promise<void> | undefined
  async function shutdown() {
    for (const client of wss.clients) client.terminate()
    await Promise.all([
      new Promise<void>((resolve, reject) =>
        wss.close((error) => (error ? reject(error) : resolve())),
      ),
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
        server.closeAllConnections()
      }),
    ])
    if (options.home) await removeServerInfo(options.home, instanceId)
  }
  const authority = `${address === '::1' ? '[::1]' : address}:${bound.port}`
  const httpUrl = 'http://' + authority,
    wsUrl = 'ws://' + authority + WS_PATH
  if (options.home) {
    try {
      await writeServerInfo(options.home, {
        version: 1,
        instanceId,
        token,
        httpUrl,
        wsUrl,
        pid: process.pid,
        port: bound.port,
        protocol: PROTOCOL_VERSION,
        serverVersion: version,
        startedAt: new Date().toISOString(),
      })
    } catch (error) {
      await shutdown()
      throw error
    }
  }
  return {
    token,
    instanceId,
    port: bound.port,
    httpUrl,
    wsUrl,
    close() {
      return (closing ??= shutdown())
    },
  }
}
