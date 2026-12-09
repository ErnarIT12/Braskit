import { expect, test, vi } from 'vitest'
import pkg from '../package.json' with { type: 'json' }
import { openConnection, reduceConnection, type ConnectionState } from './connection.ts'
const start: ConnectionState = { status: 'connecting' }
const server = { name: 'braskit-server', version: '0.0.0' }
const session = { id: 'session-1', scopes: ['read'] }
const welcome = JSON.stringify({ type: 'welcome', protocol: 1, server, session })
const token = 'x'.repeat(43)
const failed = { status: 'failed', message: 'Cannot reach the Braskit server' }
test('accepts welcome and reports subsequent closure', () => {
  const state = reduceConnection(start, { type: 'message', raw: welcome })
  expect(state).toEqual({ status: 'connected', protocol: 1, server })
  expect(reduceConnection(state, { type: 'close', code: 1006 })).toEqual({
    status: 'closed',
    code: 1006,
  })
})
test('preserves negotiation errors through closure', () => {
  const raw = JSON.stringify({
    type: 'error',
    code: 'protocol_mismatch',
    message: 'Unsupported protocol',
    supported: [1],
  })
  const state = reduceConnection(start, { type: 'message', raw })
  expect(state).toEqual({ status: 'incompatible', message: 'Unsupported protocol', supported: [1] })
  expect(reduceConnection(state, { type: 'close', code: 4426 })).toBe(state)
})
test('reports a rejected token through the closure that follows', () => {
  const raw = JSON.stringify({
    type: 'error',
    code: 'unauthorized',
    message: 'Invalid token',
    supported: [1],
  })
  const state = reduceConnection(start, { type: 'message', raw })
  expect(state).toEqual({ status: 'unauthorized', message: 'Invalid token' })
  expect(reduceConnection(state, { type: 'close', code: 4401 })).toBe(state)
})
test('rejects malformed messages', () =>
  expect(reduceConnection(start, { type: 'message', raw: 'nope' })).toEqual({
    status: 'failed',
    message: 'Unexpected message from server',
  }))
test('reports an unreachable server', () => {
  expect(reduceConnection(start, { type: 'socket-error' })).toEqual(failed)
  expect(reduceConnection(start, { type: 'close', code: 1006 })).toEqual(failed)
})
test('waits for close after a connected socket reports an error', () => {
  const connected = reduceConnection(start, { type: 'message', raw: welcome })
  const afterError = reduceConnection(connected, { type: 'socket-error' })
  expect(afterError).toBe(connected)
  expect(reduceConnection(afterError, { type: 'close', code: 1006 })).toEqual({
    status: 'closed',
    code: 1006,
  })
})
test('ignores further messages after welcome', () => {
  const connected = reduceConnection(start, { type: 'message', raw: welcome })
  expect(reduceConnection(connected, { type: 'message', raw: 'garbage' })).toBe(connected)
})
test('shows the server explanation for bad messages', () => {
  const raw = JSON.stringify({
    type: 'error',
    code: 'bad_message',
    message: 'Invalid hello',
    supported: [1],
  })
  expect(reduceConnection(start, { type: 'message', raw })).toEqual({
    status: 'failed',
    message: 'Invalid hello',
  })
})
test.each([
  { status: 'failed', message: 'offline' },
  { status: 'closed', code: 1006 },
] as const)('preserves $status', (state) => {
  expect(reduceConnection(state, { type: 'message', raw: welcome })).toBe(state)
  expect(reduceConnection(state, { type: 'close', code: 1000 })).toBe(state)
  expect(reduceConnection(state, { type: 'socket-error' })).toBe(state)
})

function mockConnection() {
  const socket = {
    onopen: null as (() => void) | null,
    onmessage: null as ((event: { data: unknown }) => void) | null,
    onerror: null as (() => void) | null,
    onclose: null as ((event: { code: number }) => void) | null,
    send: vi.fn(),
    close: vi.fn(),
  }
  const Socket = vi.fn(
    class {
      constructor() {
        return socket
      }
    },
  )
  const onState = vi.fn()
  const endpoint = { wsUrl: 'ws://localhost/ws', token }
  const cleanup = openConnection(endpoint, onState, Socket as unknown as typeof WebSocket)
  return { Socket, socket, onState, cleanup }
}
test('announces connecting and sends the versioned hello with the token on open', () => {
  const { Socket, socket, onState } = mockConnection()
  // The token travels in the first message only, never in the URL.
  expect(Socket.mock.calls).toEqual([['ws://localhost/ws']])
  expect(onState.mock.calls).toEqual([[start]])
  expect(socket.send).not.toHaveBeenCalled()
  socket.onopen?.()
  expect(__BRASKIT_WEB_VERSION__).toBe(pkg.version)
  expect(socket.send).toHaveBeenCalledWith(
    JSON.stringify({
      type: 'hello',
      token,
      protocol: 1,
      client: { name: 'braskit-web', version: pkg.version },
    }),
  )
})
test('rejects binary messages', () => {
  const { socket, onState } = mockConnection()
  socket.onmessage?.({ data: new Uint8Array([1]) })
  expect(onState).toHaveBeenLastCalledWith({
    status: 'failed',
    message: 'Unexpected message from server',
  })
})
test('reports a socket constructor failure', () => {
  class BrokenSocket {
    constructor() {
      throw new Error('unavailable')
    }
  }
  const onState = vi.fn()
  const endpoint = { wsUrl: 'ws://localhost/ws', token }
  openConnection(endpoint, onState, BrokenSocket as unknown as typeof WebSocket)
  expect(onState.mock.calls).toEqual([[start], [failed]])
})
test('clears listeners and closes on cleanup', () => {
  const { socket, cleanup } = mockConnection()
  cleanup()
  expect([socket.onopen, socket.onmessage, socket.onerror, socket.onclose]).toEqual([
    null,
    null,
    null,
    null,
  ])
  expect(socket.close).toHaveBeenCalledOnce()
})
test('only notifies listeners of state changes', () => {
  const { socket, onState } = mockConnection()
  socket.onmessage?.({ data: welcome })
  socket.onerror?.()
  socket.onmessage?.({ data: welcome })
  socket.onclose?.({ code: 1006 })
  expect(onState.mock.calls).toEqual([
    [start],
    [{ status: 'connected', protocol: 1, server }],
    [{ status: 'closed', code: 1006 }],
  ])
})
