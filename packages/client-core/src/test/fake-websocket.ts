import type { SocketHandlers, WebSocketFactory } from '../connection.ts'
import { PROTOCOL_VERSION, type Timers, decodeClientMessage } from '@braskit/contracts'
import type { RpcServer } from '@braskit/rpc'
export class FakeSocket {
  sent: string[] = []
  closed = false
  readonly handlers: SocketHandlers
  constructor(handlers: SocketHandlers) {
    this.handlers = handlers
  }
  open() {
    this.handlers.open()
  }
  message(value: unknown) {
    this.handlers.message(JSON.stringify(value))
  }
  send(text: string) {
    this.sent.push(text)
  }
  close(code = 1000, reason = '') {
    this.closed = true
    this.handlers.close(code, reason)
  }
}
export function fixture() {
  const sockets: FakeSocket[] = []
  const WebSocket: WebSocketFactory = (_url, h) => {
    const socket = new FakeSocket(h)
    sockets.push(socket)
    return socket
  }
  let now = 0
  const jobs = new Map<unknown, { at: number; fn: () => void }>()
  const timers: Timers = {
    setTimeout(fn, ms) {
      const id = {}
      jobs.set(id, { at: now + ms, fn })
      return id
    },
    clearTimeout(id) {
      jobs.delete(id)
    },
  }
  function advance(ms: number) {
    const end = now + ms
    for (;;) {
      const next = [...jobs].sort((a, b) => a[1].at - b[1].at)[0]
      if (!next || next[1].at > end) break
      now = next[1].at
      jobs.delete(next[0])
      next[1].fn()
    }
    now = end
  }
  const requests: { attempt: number; refresh: boolean }[] = []
  const token = 'x'.repeat(32)
  const options = {
    WebSocket,
    timers,
    clock: { now: () => now },
    random: () => 0.5,
    newId: () => '86692944-7975-441a-a580-d04d47d463cc',
    client: { name: 'client', version: '1' },
    endpoint(request: { attempt: number; refresh: boolean }) {
      requests.push(request)
      return Promise.resolve({ wsUrl: 'ws://local', token })
    },
  }
  return { sockets, options, advance, jobs, requests, token }
}
export const welcome = {
  type: 'welcome',
  server: { name: 'braskit-server', version: '1' },
  protocol: PROTOCOL_VERSION,
  session: { id: 'local', scopes: ['read', 'write'] },
}
export function serve(socket: FakeSocket, server: RpcServer, token: string) {
  let receive: (text: string) => void = handshake
  let disconnect: (() => void) | undefined
  function handshake(text: string) {
    const decoded = decodeClientMessage(text)
    if (!decoded.ok || decoded.message.token !== token) throw Error('Invalid hello')
    server.connect(
      {
        send: (text) => socket.handlers.message(text),
        close: (code, reason) => socket.close(code, reason),
        onMessage(fn) {
          receive = fn
        },
        onClose(fn) {
          disconnect = fn
        },
      },
      { id: 'local', scopes: ['read', 'write'] },
    )
    socket.message(welcome)
  }
  const send = socket.send.bind(socket)
  socket.send = (text) => {
    send(text)
    receive(text)
  }
  const close = socket.close.bind(socket)
  socket.close = (code, reason) => {
    disconnect?.()
    close(code, reason)
  }
  socket.open()
}
