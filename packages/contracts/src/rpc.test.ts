import { expect, test } from 'vitest'
import { z } from 'zod'
import {
  decodeRpcClientMessage,
  decodeRpcServerMessage,
  defineLiveTopic,
  defineTopic,
} from './rpc.ts'
const call = { type: 'call', id: 1, method: 'x', params: null }
const subscribe = { type: 'subscribe', id: 1, topic: 'x', params: {}, resumeFrom: 0 }
const error = { code: 'internal', message: 'Failed' }
test.each([
  call,
  subscribe,
  { ...call, method: 'x'.repeat(64), id: Number.MAX_SAFE_INTEGER },
  { ...subscribe, topic: 'x'.repeat(64) },
  { type: 'subscribe', id: 1, topic: 'x', params: {} },
  { type: 'unsubscribe', id: 1 },
])('round trips $type', (message) =>
  expect(decodeRpcClientMessage(JSON.stringify(message))).toEqual(message),
)
test.each([
  { type: 'result', id: 1, ok: true, value: null },
  { type: 'result', id: 1, ok: false, error },
  {
    type: 'result',
    id: 1,
    ok: false,
    error: { ...error, data: { reason: 'project_path_exists' } },
  },
  { type: 'sub_end', sub: 1 },
  { type: 'snapshot', sub: 1, seq: 0, data: [] },
  { type: 'resumed', sub: 1, from: 0 },
  { type: 'delta', sub: 1, seq: 1, data: {} },
  { type: 'live', sub: 1, data: { append: 'text' } },
  { type: 'sub_end', sub: 1, error },
])('round trips $type', (message) =>
  expect(decodeRpcServerMessage(JSON.stringify(message))).toEqual(message),
)
test.each([
  { ...call, method: '' },
  { ...subscribe, topic: '' },
  { ...subscribe, topic: 'x'.repeat(65) },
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
  { type: 'result', id: 1, ok: false, error: { ...error, message: '' } },
  { type: 'live', data: {} },
  { type: 'live', sub: 0, data: {} },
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
  { type: 'result', head: '{"type":"result","id":1,"ok":false,' },
  { type: 'sub_end', head: '{"type":"sub_end","sub":1,' },
])('does not throw on deeply nested error data in $type', ({ head }) => {
  const nested = '['.repeat(10000) + ']'.repeat(10000)
  const raw = head + '"error":{"code":"internal","message":"x","data":' + nested + '}}'
  expect(() => decodeRpcServerMessage(raw)).not.toThrow()
})
test.each(['null', '[]', '123', '"x"'])('rejects non-object JSON %s in either direction', (raw) => {
  expect(decodeRpcClientMessage(raw)).toBeNull()
  expect(decodeRpcServerMessage(raw)).toBeNull()
})
test('defines a live topic with its own snapshot and live schemas', () => {
  const topic = defineLiveTopic({
    name: 'feed',
    scope: 'read',
    params: z.strictObject({ id: z.string() }),
    snapshot: z.object({ text: z.string() }),
    live: z.object({ append: z.string() }),
  })
  expect(topic.kind).toBe('live')
  expect(topic.name).toBe('feed')
  expect(topic.scope).toBe('read')
  expect(topic.params.parse({ id: 'a' })).toEqual({ id: 'a' })
  expect(topic.params.safeParse({}).success).toBe(false)
  expect(topic.snapshot.parse({ text: 'a' })).toEqual({ text: 'a' })
  expect(topic.live.parse({ append: 'b' })).toEqual({ append: 'b' })
  expect(topic.live.safeParse({ text: 'b' }).success).toBe(false)
})
test('tells a live topic from a delta topic by its kind', () => {
  const schema = z.object({})
  const live = defineLiveTopic({
    name: 'a',
    scope: 'read',
    params: schema,
    snapshot: schema,
    live: schema,
  })
  const delta = defineTopic({
    name: 'a',
    scope: 'read',
    params: schema,
    snapshot: schema,
    delta: schema,
  })
  expect([live.kind, delta.kind]).toEqual(['live', 'topic'])
})
