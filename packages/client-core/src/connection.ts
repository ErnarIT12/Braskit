import {
  decodeServerMessage,
  PROTOCOL_VERSION,
  type Scope,
  type Endpoint,
  type Timers,
  type Clock,
  type Logger,
} from '@braskit/contracts'
import { createStore } from 'zustand/vanilla'
import { createRpcClient } from '@braskit/rpc'
export type SocketHandlers = {
  open(): void
  message(data: string): void
  close(code: number, reason: string): void
  error(): void
}
export type SocketLike = { send(data: string): void; close(code?: number, reason?: string): void }
export type WebSocketFactory = (url: string, handlers: SocketHandlers) => SocketLike
export type ConnectionState =
  | { status: 'connecting'; attempt: number }
  | {
      status: 'open'
      protocol: number
      session: { id: string; scopes: Scope[] }
      server: { name: string; version: string }
    }
  | { status: 'disposed' }
  | { status: 'reconnecting'; attempt: number; retryAt: number; reason: string }
  | { status: 'unauthorized'; message: string }
  | { status: 'incompatible'; message: string; supported: number[] }
export type SessionOptions = {
  endpoint(request: { attempt: number; refresh: boolean }): Promise<Endpoint>
  WebSocket: WebSocketFactory
  timers: Timers
  clock: Clock
  random(): number
  newId(): string
  client: { name: string; version: string }
  helloTimeoutMs?: number
  logger?: Logger
}
export function createConnection(options: SessionOptions) {
  const connection = createStore<ConnectionState>(() => ({ status: 'connecting', attempt: 1 }))
  const rpc = createRpcClient(options)
  let socket: SocketLike | undefined
  void options.endpoint({ attempt: 1, refresh: false }).then(({ wsUrl, token }) => {
    if (connection.getState().status === 'disposed') return
    let current: SocketLike | undefined
    let opened = false,
      ready = false,
      helloSent = false
    function sendHello() {
      if (!current || !opened || ready || helloSent || connection.getState().status === 'disposed')
        return
      helloSent = true
      current.send(
        JSON.stringify({
          type: 'hello',
          protocol: PROTOCOL_VERSION,
          client: options.client,
          token,
        }),
      )
    }
    current = options.WebSocket(wsUrl, {
      open() {
        opened = true
        sendHello()
      },
      message(data) {
        const msg = decodeServerMessage(data)
        if (msg?.type === 'welcome' && connection.getState().status !== 'disposed') {
          ready = true
          connection.setState(
            { status: 'open', server: msg.server, protocol: msg.protocol, session: msg.session },
            true,
          )
          if (current && connection.getState().status !== 'disposed') rpc.attach(current)
        }
      },
      close() {},
      error() {},
    })
    if (connection.getState().status === 'disposed') {
      current.close(1000)
      return
    }
    socket = current
    if (ready) rpc.attach(current)
    else sendHello()
  })
  return {
    connection,
    rpc,
    dispose() {
      connection.setState({ status: 'disposed' }, true)
      socket?.close(1000)
      rpc.dispose()
    },
  }
}
