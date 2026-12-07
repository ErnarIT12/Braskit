import { createServer } from 'node:http'
import { once } from 'node:events'
import { getRequestListener } from '@hono/node-server'
import { WS_PATH } from '@braskit/contracts'
import { createApp } from './http.ts'
import { isLoopbackHost, refuseHost } from './loopback.ts'

export type StartServerOptions = {
  host?: string
  port?: number
  version: string
  helloTimeoutMs?: number
}
export type RunningServer = { port: number; httpUrl: string; wsUrl: string; close(): Promise<void> }
export async function startServer(options: StartServerOptions): Promise<RunningServer> {
  const { host = '127.0.0.1', port = 0, version } = options
  if (!isLoopbackHost(host)) throw new Error(refuseHost(host))
  const address = host === 'localhost' ? '127.0.0.1' : host
  const server = createServer(getRequestListener(createApp(version).fetch))
  server.listen(port, address)
  await once(server, 'listening')
  const bound = server.address()
  if (!bound || typeof bound === 'string') throw new Error('Missing server address')
  const authority = `${address === '::1' ? '[::1]' : address}:${bound.port}`
  return {
    port: bound.port,
    httpUrl: 'http://' + authority,
    wsUrl: 'ws://' + authority + WS_PATH,
    async close() {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
        server.closeAllConnections()
      })
    },
  }
}
