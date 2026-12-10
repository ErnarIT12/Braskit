import { PROTOCOL_VERSION } from './protocol.ts'
import { expect, test } from 'vitest'
import { parseServerInfo } from './server-info.ts'
test('reads complete server metadata', () => {
  const info = {
    version: 1,
    instanceId: 'one',
    pid: 1,
    port: 123,
    httpUrl: 'http://localhost:123',
    wsUrl: 'ws://localhost:123/ws',
    protocol: PROTOCOL_VERSION,
    token: 'x'.repeat(43),
    serverVersion: '0',
    startedAt: '2026-12-08T00:00:00Z',
  }
  expect(parseServerInfo(JSON.stringify(info))).toEqual(info)
  expect(parseServerInfo('{')).toBeNull()
  expect(parseServerInfo(JSON.stringify({ ...info, token: undefined }))).toBeNull()
})
