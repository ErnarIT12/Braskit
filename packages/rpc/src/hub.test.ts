import { expect, test, vi } from 'vitest'
import {
  decodeRpcServerMessage,
  defineCollectionQueryTopic,
  defineCollectionTopic,
  defineLiveTopic,
  WS_CLOSE_SLOW_CONSUMER,
  defineTopic,
  type CollectionOp,
  type RpcServerMessage,
  type Scope,
} from '@braskit/contracts'
import { z } from 'zod'
import {
  collectionQueryTopic,
  collectionTopic,
  createRpcServer,
  liveTopic,
  topic,
  type TopicHandler,
} from './server.ts'
import { RpcFailure } from './errors.ts'
const def = defineTopic({
  name: 'numbers',
  scope: 'read',
  params: z.number(),
  snapshot: z.number(),
  delta: z.number(),
})
const numbers = topic(def, { snapshot: (p) => p, delta: (p, b) => (p === 1 ? b.position : null) })
function setup(
  scopes: Scope[] = ['read'],
  topics: TopicHandler[] = [numbers],
  bufferedAmount?: () => number,
) {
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
  const closeTransport = vi.fn()
  let receive = (_text: string) => {},
    close = () => {}
  server.connect(
    {
      send: (text) => messages.push(JSON.parse(text)),
      close: closeTransport,
      ...(bufferedAmount && { bufferedAmount }),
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
    closeTransport,
    publishLive: server.publishLive,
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
const itemsByGroup = defineCollectionQueryTopic({
  name: 'items.byGroup',
  scope: 'read',
  collection: 'items',
  params: z.object({ group: z.string() }),
  entity: z.object({ id: z.string(), group: z.string() }),
  match: ({ group }, item) => item.group === group,
})
function setupQuery() {
  const h = setup(
    ['read'],
    [
      collectionQueryTopic(itemsByGroup, {
        page: ({ group }, { session }) => ({
          items: [{ id: session.id, group }],
          hasMore: group === 'a',
        }),
      }),
    ],
  )
  return {
    ...h,
    subscribe: (id: number, group: string, resumeFrom?: number) =>
      h.send({ type: 'subscribe', id, topic: itemsByGroup.name, params: { group }, resumeFrom }),
  }
}
function groupQuery<E extends { id: string; group: string }>(entity: z.ZodType<E>, row: E) {
  const topicDef = defineCollectionQueryTopic({
    name: 'items.byGroup',
    scope: 'read',
    collection: 'items',
    params: z.object({ group: z.string() }),
    entity,
    match: ({ group }, item) => item.group === group,
  })
  return collectionQueryTopic(topicDef, {
    page: () => ({ items: [row], hasMore: false }),
  })
}
const upsert = (entity: { id: string } & Record<string, unknown>): CollectionOp => ({
  op: 'upsert',
  collection: 'items',
  entity,
})
test('matches deltas against the same normalized entity as the snapshot', () => {
  const entity = z.object({ id: z.string(), group: z.string().toLowerCase() })
  const row = { id: 'x', group: 'A' }
  const h = setup(['read'], [groupQuery(entity, row)])
  h.send({ type: 'subscribe', id: 1, topic: 'items.byGroup', params: { group: 'a' } })
  h.publish([upsert(row)])
  expect(h.messages).toEqual([
    {
      type: 'snapshot',
      sub: 1,
      seq: 10,
      data: { items: [{ id: 'x', group: 'a' }], hasMore: false },
    },
    {
      type: 'delta',
      sub: 1,
      seq: 11,
      data: { upsert: [{ id: 'x', group: 'a' }], remove: [] },
    },
  ])
})
test('applies entity transforms to an outgoing delta exactly once', () => {
  const entity = z.object({
    id: z.string(),
    group: z.string(),
    mark: z.string().transform((s) => s + '!'),
  })
  const row = { id: 'x', group: 'a', mark: 'm' }
  const h = setup(['read'], [groupQuery(entity, row)])
  h.send({ type: 'subscribe', id: 1, topic: 'items.byGroup', params: { group: 'a' } })
  h.publish([upsert(row)])
  expect(h.messages[1]).toMatchObject({ data: { upsert: [{ mark: 'm!' }] } })
})
test('ends only the query subscription whose upsert fails the entity schema', () => {
  const entity = z.object({ id: z.string(), group: z.string() })
  const h = setup(['read'], [groupQuery(entity, { id: 'x', group: 'a' }), numbers])
  h.send({ type: 'subscribe', id: 1, topic: 'items.byGroup', params: { group: 'a' } })
  h.sub(2)
  h.publish([upsert({ id: 'bad', group: 5 })])
  h.publish([upsert({ id: 'good', group: 'a' })])
  expect(h.messages.slice(2)).toEqual([
    { ...internalEnd, sub: 1 },
    { type: 'delta', sub: 2, seq: 11, data: 11 },
    { type: 'delta', sub: 2, seq: 12, data: 12 },
  ])
  expect(h.logger.error).toHaveBeenCalledWith('Subscription failed', {
    cause: expect.any(RpcFailure),
  })
})
test('keeps each query subscription on its own params after another unsubscribes', () => {
  const h = setupQuery()
  h.subscribe(1, 'a')
  h.subscribe(2, 'b')
  const first = { id: 'one', group: 'a' }
  const second = { id: 'two', group: 'b' }
  h.publish([upsert(first)])
  h.publish([upsert(second)])
  h.send({ type: 'unsubscribe', id: 1 })
  h.publish([upsert(first), upsert(second)])
  expect(h.messages.slice(2)).toEqual([
    { type: 'delta', sub: 1, seq: 11, data: { upsert: [first], remove: [] } },
    { type: 'delta', sub: 2, seq: 12, data: { upsert: [second], remove: [] } },
    { type: 'delta', sub: 2, seq: 13, data: { upsert: [second], remove: [] } },
  ])
})
test('passes the parsed params to page and match', () => {
  const page = vi.fn(() => ({ items: [], hasMore: false }))
  const lowered = defineCollectionQueryTopic({
    name: 'items.lowered',
    scope: 'read',
    collection: 'items',
    params: z.object({ group: z.string().toLowerCase() }),
    entity: z.object({ id: z.string(), group: z.string() }),
    match: ({ group }, item) => item.group === group,
  })
  const h = setup(['read'], [collectionQueryTopic(lowered, { page })])
  h.send({ type: 'subscribe', id: 1, topic: 'items.lowered', params: { group: 'A' } })
  expect(page).toHaveBeenCalledWith({ group: 'a' }, expect.anything())
  h.publish([upsert({ id: 'one', group: 'a' }), upsert({ id: 'two', group: 'A' })])
  expect(h.messages.slice(1)).toEqual([
    { type: 'delta', sub: 1, seq: 11, data: { upsert: [{ id: 'one', group: 'a' }], remove: [] } },
  ])
})
test('snapshots each query page with its hasMore flag', () => {
  const h = setupQuery()
  h.subscribe(1, 'a')
  h.subscribe(2, 'b')
  expect(h.messages).toEqual([
    {
      type: 'snapshot',
      sub: 1,
      seq: 10,
      data: { items: [{ id: 's', group: 'a' }], hasMore: true },
    },
    {
      type: 'snapshot',
      sub: 2,
      seq: 10,
      data: { items: [{ id: 's', group: 'b' }], hasMore: false },
    },
  ])
})
test('sends matching upserts and all collection removals to each query', () => {
  const h = setupQuery()
  h.subscribe(1, 'a')
  h.subscribe(2, 'b')
  const a = { id: 'one', group: 'a' }
  const b = { id: 'two', group: 'b' }
  h.publish([
    { op: 'upsert', collection: 'items', entity: a },
    { op: 'upsert', collection: 'items', entity: b },
    { op: 'remove', collection: 'items', id: 'gone' },
    { op: 'remove', collection: 'other', id: 'unrelated' },
    { op: 'upsert', collection: 'other', entity: { id: 'foreign', group: 'a' } },
  ])
  expect(h.messages.slice(2)).toEqual([
    { type: 'delta', sub: 1, seq: 11, data: { upsert: [a], remove: ['gone'] } },
    { type: 'delta', sub: 2, seq: 11, data: { upsert: [b], remove: ['gone'] } },
  ])
})
test('resumes a query with only matching changes after the cursor', () => {
  const h = setupQuery()
  const item = { id: 'one', group: 'a' }
  h.publish([{ op: 'remove', collection: 'items', id: 'before' }])
  h.publish([{ op: 'upsert', collection: 'items', entity: { id: 'two', group: 'b' } }])
  h.publish([{ op: 'upsert', collection: 'items', entity: item }])
  h.subscribe(1, 'a', 11)
  expect(h.messages).toEqual([
    { type: 'resumed', sub: 1, from: 11 },
    { type: 'delta', sub: 1, seq: 13, data: { upsert: [item], remove: [] } },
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

const livePreview = defineLiveTopic({
  name: 'preview',
  scope: 'read',
  params: z.string(),
  snapshot: z.string(),
  live: z.string(),
})
const previews = liveTopic(livePreview, { key: (id) => id, snapshot: (id) => 'snapshot:' + id })

test('isolates live previews by key and never replays them through the durable cursor', () => {
  const h = setup(['read'], [numbers, previews])
  h.publishLive('preview', 'left', 'before attaching')
  h.send({ type: 'subscribe', id: 1, topic: 'preview', params: 'left', resumeFrom: 10 })
  h.send({ type: 'subscribe', id: 2, topic: 'preview', params: 'right' })
  h.publish()
  h.publishLive('preview', 'left', 'left delta')
  h.send({ type: 'unsubscribe', id: 1 })
  h.publishLive('preview', 'left', 'after unsubscribe')
  h.publishLive('preview', 'right', 'right delta')
  expect(h.messages).toEqual([
    { type: 'snapshot', sub: 1, seq: 10, data: 'snapshot:left' },
    { type: 'snapshot', sub: 2, seq: 10, data: 'snapshot:right' },
    { type: 'live', sub: 1, data: 'left delta' },
    { type: 'live', sub: 2, data: 'right delta' },
  ])
})

test('disconnects stalled preview readers before adding another frame', () => {
  let buffered = 0
  const h = setup(['read'], [previews], () => buffered)
  h.send({ type: 'subscribe', id: 1, topic: 'preview', params: 'left' })
  buffered = 512 * 1024
  h.publishLive('preview', 'left', 'not queued')
  h.publishLive('preview', 'left', 'detached')
  expect(h.messages).toEqual([{ type: 'snapshot', sub: 1, seq: 10, data: 'snapshot:left' }])
  expect(h.closeTransport).toHaveBeenCalledExactlyOnceWith(
    WS_CLOSE_SLOW_CONSUMER,
    'Slow live consumer',
  )
})

test('live snapshots share the buffer bound without changing durable subscriptions', () => {
  const h = setup(['read'], [numbers, previews], () => 512 * 1024)
  h.sub(1)
  h.send({ type: 'subscribe', id: 2, topic: 'preview', params: 'left' })
  expect(h.messages).toEqual([{ type: 'snapshot', sub: 1, seq: 10, data: 1 }])
  expect(h.closeTransport).toHaveBeenCalledExactlyOnceWith(
    WS_CLOSE_SLOW_CONSUMER,
    'Slow live consumer',
  )
})
