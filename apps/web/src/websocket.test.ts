import type { SocketHandlers } from '@braskit/client-core'
import { afterEach, expect, test, vi } from 'vitest'
import { browserWebSocket } from './websocket.ts'

class FakeWebSocket {
  static instances: FakeWebSocket[] = []
  onopen: (() => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onclose: ((event: { code: number; reason: string }) => void) | null = null
  onerror: (() => void) | null = null
  readonly sent: string[] = []
  readonly closed: unknown[][] = []
  readonly url: string
  constructor(url: string) {
    this.url = url
    FakeWebSocket.instances.push(this)
  }
  send(data: string) {
    this.sent.push(data)
  }
  close(...args: unknown[]) {
    this.closed.push(args)
  }
}

afterEach(() => {
  FakeWebSocket.instances = []
  vi.unstubAllGlobals()
})

function connect() {
  vi.stubGlobal('WebSocket', FakeWebSocket)
  const handlers = {
    open: vi.fn(),
    message: vi.fn(),
    close: vi.fn(),
    error: vi.fn(),
  } satisfies SocketHandlers
  const socket = browserWebSocket('ws://127.0.0.1:1/ws', handlers)
  const [raw] = FakeWebSocket.instances
  if (!raw) throw new Error('No socket was created')
  return { handlers, socket, raw }
}

test('opens a socket to the url', () => {
  const { raw } = connect()
  expect(raw.url).toBe('ws://127.0.0.1:1/ws')
})

test('passes open, string messages, errors and close with its code and reason', () => {
  const { handlers, raw } = connect()
  raw.onopen?.()
  raw.onmessage?.({ data: '{"type":"welcome"}' })
  raw.onerror?.()
  raw.onclose?.({ code: 4401, reason: 'denied' })
  expect(handlers.open).toHaveBeenCalledTimes(1)
  expect(handlers.message).toHaveBeenCalledExactlyOnceWith('{"type":"welcome"}')
  expect(handlers.error).toHaveBeenCalledTimes(1)
  expect(handlers.close).toHaveBeenCalledExactlyOnceWith(4401, 'denied')
})

test('does not pass binary frames on', () => {
  const { handlers, raw } = connect()
  raw.onmessage?.({ data: new Blob(['x']) })
  raw.onmessage?.({ data: new ArrayBuffer(1) })
  expect(handlers.message).not.toHaveBeenCalled()
})

test('sends and closes through the socket', () => {
  const { socket, raw } = connect()
  socket.send('hello')
  socket.close(1000, 'bye')
  socket.close()
  expect(raw.sent).toEqual(['hello'])
  expect(raw.closed).toEqual([[1000, 'bye'], []])
})
