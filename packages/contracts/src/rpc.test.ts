import { expect, test, vi } from 'vitest'
import { decodeRpcClientMessage, decodeRpcServerMessage } from './rpc.ts'
const call = { type: 'call', id: 1, method: 'x', params: null }
const subscribe = { type: 'subscribe', id: 1, topic: 'x', params: {}, resumeFrom: 0 }
const error = { code: 'internal', message: 'Failed' }
test.each([call, subscribe, { type: 'unsubscribe', id: 1 }])('round trips $type', (message) =>
  expect(decodeRpcClientMessage(JSON.stringify(message))).toEqual(message),
)
test.each([
  { type: 'result', id: 1, ok: true, value: null },
  { type: 'result', id: 1, ok: false, error },
  { type: 'snapshot', sub: 1, seq: 0, data: [] },
  { type: 'resumed', sub: 1, from: 0 },
  { type: 'delta', sub: 1, seq: 1, data: {} },
  { type: 'sub_end', sub: 1, error },
])('round trips $type', (message) =>
  expect(decodeRpcServerMessage(JSON.stringify(message))).toEqual(message),
)
test.each([
  { type: 'other' },
  { ...call, id: 0 },
  { ...call, id: 1.5 },
  { ...call, id: Number.MAX_SAFE_INTEGER + 1 },
  { ...subscribe, resumeFrom: -1 },
  { ...call, method: 'x'.repeat(65) },
])('rejects invalid client envelopes', (message) =>
  expect(decodeRpcClientMessage(JSON.stringify(message))).toBeNull(),
)
test.each([
  { type: 'delta', sub: 1, seq: 0, data: {} },
  { type: 'result', id: 1, ok: false, error: { ...error, message: 'x'.repeat(501) } },
])('rejects invalid server envelopes', (message) =>
  expect(decodeRpcServerMessage(JSON.stringify(message))).toBeNull(),
)
test('rejects malformed JSON in either direction', () => {
  expect(decodeRpcClientMessage('{')).toBeNull()
  expect(decodeRpcServerMessage('{')).toBeNull()
})
test.each([
  { type: 'result', id: 1, ok: false },
  { type: 'sub_end', sub: 1 },
])('contains validation exceptions in $type', (envelope) => {
  const parse = vi.spyOn(JSON, 'parse').mockReturnValueOnce({
    ...envelope,
    error: {
      ...error,
      get data(): unknown {
        throw new RangeError('Validation depth exceeded')
      },
    },
  })
  try {
    expect(decodeRpcServerMessage('{}')).toBeNull()
  } finally {
    parse.mockRestore()
  }
})
