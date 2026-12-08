import { expect, test, vi } from 'vitest'
import {
  decodeRpcServerMessage,
  defineCollectionTopic,
  defineTopic,
  type CollectionOp,
  type RpcServerMessage,
  type Scope,
} from '@braskit/contracts'
import { z } from 'zod'
import { collectionTopic, createRpcServer, topic, type TopicHandler } from './server.ts'
import { RpcFailure } from './errors.ts'
const def = defineTopic({
  name: 'numbers',
  scope: 'read',
  params: z.number(),
  snapshot: z.number(),
  delta: z.number(),
})
const numbers = topic(def, { snapshot: (p) => p, delta: (p, b) => (p === 1 ? b.position : null) })
function setup(scopes: Scope[] = ['read'], topics: TopicHandler[] = [numbers]) {
  let position = 10
  const logger = { warn: vi.fn(), error: vi.fn() }
  const server = createRpcServer({
    topics,
    methods: [],
    position: () => position,
    bufferSize: 2,
    logger,
  })
  const messages: RpcServerMessage[] = []
  let receive = (_text: string) => {},
    close = () => {}
  server.connect(
    {
      send: (text) => messages.push(JSON.parse(text)),
      close: vi.fn(),
      onMessage: (fn) => {
        receive = fn
      },
      onClose: (fn) => {
        close = fn
      },
    },
    { id: 's', scopes },
  )
  const send = (msg: unknown) => receive(JSON.stringify(msg))
  return {
    logger,
    messages,
    send,
    close,
    sub: (id: number, params = 1, resumeFrom?: number) =>
      send({ type: 'subscribe', id, params, topic: 'numbers', resumeFrom }),
    publish: (ops: CollectionOp[] = []) => server.publish({ position: ++position, ops }),
  }
}
test('filters deltas and releases subscriptions', () => {
  const h = setup()
  h.sub(1)
  h.sub(2, 0)
  h.publish()
  expect(h.messages).toEqual([
    { type: 'snapshot', sub: 1, data: 1, seq: 10 },
    { type: 'snapshot', sub: 2, data: 0, seq: 10 },
    { type: 'delta', sub: 1, data: 11, seq: 11 },
  ])
  h.send({ type: 'unsubscribe', id: 1 })
  h.publish()
  expect(h.messages).toHaveLength(3)
  h.sub(3)
  h.close()
  h.publish()
  expect(h.messages).toHaveLength(4)
})
test('rejects unknown, forbidden, duplicate and excess subscriptions', () => {
  const h = setup([])
  h.sub(1)
  h.send({ type: 'subscribe', id: 2, topic: 'missing', params: 1 })
  expect(h.messages).toMatchObject([
    { error: { code: 'forbidden' } },
    { error: { code: 'unknown_topic' } },
  ])
  const full = setup()
  for (let id = 1; id <= 257; id++) full.sub(id)
  full.sub(1)
  expect(full.messages.slice(-2)).toMatchObject([
    { error: { code: 'bad_request' } },
    { error: { code: 'bad_request' } },
  ])
})
test('replays retained commits after the cursor inclusively at the floor', () => {
  const h = setup()
  h.publish()
  h.publish()
  h.publish()
  h.sub(1, 1, 11)
  expect(h.messages).toEqual([
    { type: 'resumed', sub: 1, from: 11 },
    { type: 'delta', sub: 1, seq: 12, data: 12 },
    { type: 'delta', sub: 1, seq: 13, data: 13 },
  ])
})
test.each([10, 14])('snapshots when cursor %s falls outside replay range', (from) => {
  const h = setup()
  h.publish()
  h.publish()
  h.publish()
  h.sub(1, 1, from)
  expect(h.messages).toEqual([{ type: 'snapshot', sub: 1, seq: 13, data: 1 }])
})
test('collection snapshot lists entities', () => {
  const projects = defineCollectionTopic({
    name: 'projects',
    scope: 'read',
    collection: 'projects',
    entity: z.object({ id: z.string() }),
  })
  const h = setup(['read'], [collectionTopic(projects, { list: () => [{ id: 'x' }] })])
  h.send({ type: 'subscribe', id: 1, params: {}, topic: 'projects' })
  expect(h.messages).toMatchObject([{ data: { items: [{ id: 'x' }] } }])
})
test.each([
  [
    new RpcFailure('rejected', 'x'.repeat(600), { reason: 'too_big' }),
    { code: 'rejected', message: 'x'.repeat(500), data: { reason: 'too_big' } },
  ],
  [new RpcFailure('rejected', ''), { code: 'rejected', message: 'rejected' }],
])('sends topic handler failures that the client can decode', (cause, error) => {
  const failing = topic(def, {
    snapshot: () => {
      throw cause
    },
    delta: () => null,
  })
  const h = setup(['read'], [failing])
  h.sub(1)
  expect(h.messages).toEqual([{ type: 'sub_end', sub: 1, error }])
  expect(decodeRpcServerMessage(JSON.stringify(h.messages[0]))).not.toBeNull()
})
test('rejects a repeated subscription id below the limit', () => {
  const h = setup()
  h.sub(1)
  h.sub(1)
  expect(h.messages.slice(1)).toMatchObject([
    { type: 'sub_end', sub: 1, error: { code: 'bad_request' } },
  ])
})
test.each([
  [12, [{ type: 'delta', sub: 1, seq: 13, data: 13 }]],
  [13, []],
])('replays nothing at or before cursor %s', (from, replayed) => {
  const h = setup()
  h.publish()
  h.publish()
  h.publish()
  h.sub(1, 1, from)
  expect(h.messages).toEqual([{ type: 'resumed', sub: 1, from }, ...replayed])
})
test.each([
  [9, { type: 'snapshot', sub: 1, seq: 10, data: 1 }],
  [10, { type: 'resumed', sub: 1, from: 10 }],
])('starts the replay floor at the server position for cursor %s', (from, reply) => {
  const h = setup()
  h.sub(1, 1, from)
  expect(h.messages).toEqual([reply])
})
test('delivers deltas only for the collection of the topic', () => {
  const projects = defineCollectionTopic({
    name: 'projects',
    scope: 'read',
    collection: 'projects',
    entity: z.object({ id: z.string() }),
  })
  const h = setup(['read'], [collectionTopic(projects, { list: () => [] })])
  h.send({ type: 'subscribe', id: 1, params: {}, topic: 'projects' })
  h.publish([{ op: 'upsert', collection: 'other', entity: { id: 'x' } }])
  expect(h.messages).toHaveLength(1)
  h.publish([
    { op: 'upsert', collection: 'projects', entity: { id: 'y' } },
    { op: 'remove', collection: 'projects', id: 'z' },
  ])
  expect(h.messages.slice(1)).toEqual([
    { type: 'delta', sub: 1, seq: 12, data: { upsert: [{ id: 'y' }], remove: ['z'] } },
  ])
})
test('rejects invalid subscription parameters', () => {
  const h = setup()
  h.send({ type: 'subscribe', id: 1, params: 'one', topic: 'numbers' })
  expect(h.messages).toMatchObject([{ type: 'sub_end', sub: 1, error: { code: 'bad_request' } }])
})
const internalEnd = {
  type: 'sub_end',
  sub: 1,
  error: { code: 'internal', message: 'Internal error' },
}
test('ends the subscription when the snapshot fails its schema', () => {
  const broken = topic(def, {
    snapshot: () => 'x' as unknown as number,
    delta: (_, batch) => batch.position,
  })
  const h = setup(['read'], [broken])
  h.sub(1)
  h.publish()
  expect(h.messages).toEqual([internalEnd])
  expect(h.logger.error).toHaveBeenCalledWith('Subscription failed', {
    cause: expect.any(RpcFailure),
  })
})
test('ends the subscription when a delta fails its schema', () => {
  const delta = vi
    .fn<() => number>()
    .mockReturnValueOnce('x' as unknown as number)
    .mockReturnValue(1)
  const h = setup(['read'], [topic(def, { snapshot: (p) => p, delta })])
  h.sub(1)
  h.publish()
  h.publish()
  expect(h.messages.slice(1)).toEqual([internalEnd])
  expect(h.logger.error).toHaveBeenCalledWith('Subscription failed', {
    cause: expect.any(RpcFailure),
  })
})
