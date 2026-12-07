import { expect, test } from 'vitest'
import { reduceConnection, type ConnectionState } from './connection.ts'
const start: ConnectionState = { status: 'connecting' }
const server = { name: 'braskit-server', version: '0.0.0' }
const welcome = JSON.stringify({ type: 'welcome', protocol: 1, server })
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
test('rejects malformed messages', () =>
  expect(reduceConnection(start, { type: 'message', raw: 'nope' })).toEqual({
    status: 'failed',
    message: 'Unexpected message from server',
  }))
test('reports an unreachable server', () => {
  expect(reduceConnection(start, { type: 'socket-error' })).toEqual(failed)
  expect(reduceConnection(start, { type: 'close', code: 1006 })).toEqual(failed)
})
