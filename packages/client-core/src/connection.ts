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
import { reconnectDelay } from './reconnect.ts'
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
  let socket: SocketLike | undefined,
    generation = 0,
    timer: unknown
  let refreshedToken = false
  let first = true,
    attempt = 1,
    disposed = false
  function clearTimer() {
    if (timer !== undefined) options.timers.clearTimeout(timer)
    timer = undefined
  }
  function release() {
    generation++
    clearTimer()
    rpc.detach()
    const previous = socket
    socket = undefined
    previous?.close(1000)
  }
  function retry(reason: string) {
    if (disposed) return
    if (connection.getState().status === 'connecting') refreshedToken = false

    release()
    const delay = reconnectDelay(attempt, options.random)
    timer = options.timers.setTimeout(() => {
      attempt++
      void connect()
    }, delay)
    connection.setState(
      { status: 'reconnecting', attempt, retryAt: options.clock.now() + delay, reason },
      true,
    )
  }
  async function connect() {
    if (disposed) return
    const id = ++generation,
      refresh = !first
    first = false
    connection.setState({ status: 'connecting', attempt }, true)
    if (id !== generation) return
    try {
      const { wsUrl, token } = await options.endpoint({ attempt, refresh })
      if (id !== generation) return
      let ready = false,
        opened = false,
        helloSent = false
      let current: SocketLike | undefined
      const lost = () => {
        if (id === generation) retry('Connection lost')
      }
      function sendHello() {
        if (id !== generation || !current || !opened || ready || helloSent) return
        helloSent = true
        try {
          current.send(
            JSON.stringify({
              type: 'hello',
              protocol: PROTOCOL_VERSION,
              client: options.client,
              token,
            }),
          )
        } catch {
          lost()
        }
      }
      current = options.WebSocket(wsUrl, {
        open() {
          opened = true
          sendHello()
        },
        message(data) {
          if (id !== generation) return
          if (ready) {
            rpc.receive(data)
            return
          }
          const msg = decodeServerMessage(data)
          if (msg?.type === 'error' && msg.code === 'unauthorized') {
            release()
            if (refreshedToken) {
              connection.setState({ status: 'unauthorized', message: 'Authorization failed' }, true)
            } else {
              refreshedToken = true
              attempt++
              void connect()
            }
            return
          }
          if (msg?.type === 'error' && msg.code === 'protocol_mismatch') {
            release()
            connection.setState(
              { status: 'incompatible', message: 'Unsupported protocol', supported: msg.supported },
              true,
            )
            return
          }
          if (msg?.type !== 'welcome') {
            options.logger?.warn('Invalid handshake')
            retry('Invalid handshake')
            return
          }
          clearTimer()
          refreshedToken = false
          ready = true
          attempt = 1
          connection.setState(
            { status: 'open', server: msg.server, protocol: msg.protocol, session: msg.session },
            true,
          )
          if (id === generation && current) rpc.attach(current)
        },
        error: lost,
        close: lost,
      })
      if (id !== generation) {
        current.close(1000)
        return
      }
      socket = current
      if (ready) {
        rpc.attach(current)
        return
      }
      sendHello()
      if (id !== generation || ready) return
      timer = options.timers.setTimeout(() => {
        if (id === generation) retry('Handshake timed out')
      }, options.helloTimeoutMs ?? 10000)
    } catch {
      if (id === generation) retry('Connection failed')
    }
  }
  void connect()
  return {
    connection,
    rpc,
    reconnectNow() {
      if (disposed) return
      refreshedToken = false
      release()
      attempt = 1
      void connect()
    },
    dispose() {
      if (disposed) return
      disposed = true
      release()
      rpc.dispose()
      connection.setState({ status: 'disposed' }, true)
    },
  }
}
