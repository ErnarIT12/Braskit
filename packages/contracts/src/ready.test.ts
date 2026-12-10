import { PROTOCOL_VERSION } from './protocol.ts'
import { expect, test } from 'vitest'
import { formatReadyLine, parseReadyLine } from './ready.ts'

const ready = {
  wsUrl: 'ws://127.0.0.1:47821/ws',
  httpUrl: 'http://127.0.0.1:47821',
  port: 47821,
  token: 't'.repeat(43),
  pid: 1,
  protocol: PROTOCOL_VERSION,
}

test('round-trips a ready line', () => {
  const line = formatReadyLine(ready)
  expect(line.startsWith('BRASKIT_SERVER_READY {')).toBe(true)
  expect(parseReadyLine(line)).toEqual(ready)
})
test('ignores unrelated output and broken JSON', () => {
  for (const line of [
    'Listening...',
    'BRASKIT_SERVER_READY {oops',
    'BRASKIT_SERVER_READY {"port":"x"}',
  ])
    expect(parseReadyLine(line)).toBeNull()
})

test('round-trips IPv6 loopback URLs', () => {
  const ipv6 = { ...ready, wsUrl: 'ws://[::1]:47821/ws', httpUrl: 'http://[::1]:47821' }
  expect(parseReadyLine(formatReadyLine(ipv6))).toEqual(ipv6)
})
test('rejects an HTTP URL for the WebSocket endpoint', () => {
  expect(parseReadyLine(formatReadyLine({ ...ready, wsUrl: ready.httpUrl + '/ws' }))).toBeNull()
})
test.each([0, 65536])('rejects out-of-range port %i', (port) => {
  expect(parseReadyLine(formatReadyLine({ ...ready, port }))).toBeNull()
})
