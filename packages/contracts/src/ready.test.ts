import { expect, test } from 'vitest'
import { formatReadyLine, parseReadyLine } from './ready.ts'

test('round-trips a ready line', () => {
  const ready = {
    wsUrl: 'ws://127.0.0.1:47821/ws',
    httpUrl: 'http://127.0.0.1:47821',
    port: 47821,
    protocol: 1,
  }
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
