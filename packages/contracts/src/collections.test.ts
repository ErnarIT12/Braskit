import { expect, test } from 'vitest'
import { z } from 'zod'
import {
  CollectionName,
  CollectionOp,
  defineCollectionQueryTopic,
  defineCollectionTopic,
} from './collections.ts'
test('validates collection operations and preserves entity fields', () => {
  const upsert = { op: 'upsert', collection: 'projects', entity: { id: 'a', name: 'Example' } }
  const remove = { op: 'remove', collection: 'projects', id: 'a' }
  expect(CollectionOp.parse(upsert)).toEqual(upsert)
  expect(CollectionOp.parse(remove)).toEqual(remove)
  expect(CollectionOp.safeParse({ ...upsert, entity: {} }).success).toBe(false)
  expect(CollectionOp.safeParse({ ...remove, collection: 'Projects' }).success).toBe(false)
})
test('defines snapshot and delta schemas from the entity schema', () => {
  const topic = defineCollectionTopic({
    name: 'items',
    scope: 'read',
    collection: 'items',
    entity: z.object({ id: z.string() }),
  })
  expect(topic.params.parse({})).toEqual({})
  expect(topic.params.safeParse({ extra: 1 }).success).toBe(false)
  expect(topic.snapshot.parse({ items: [{ id: 'a' }] })).toEqual({ items: [{ id: 'a' }] })
  expect(topic.delta.parse({ upsert: [], remove: ['a'] })).toEqual({ upsert: [], remove: ['a'] })
})
test('rejects an invalid collection name when defining a topic', () => {
  expect(() =>
    defineCollectionTopic({
      name: 'projects',
      scope: 'read',
      collection: 'Projects',
      entity: z.object({ id: z.string() }),
    }),
  ).toThrow(z.ZodError)
})
test.each(['a', 'a'.repeat(64), 'agent-runs_2'])('accepts collection name %s', (name) =>
  expect(CollectionName.parse(name)).toBe(name),
)
test.each(['', '1a', 'Projects', 'a'.repeat(65), "projects';--", 'projects\n'])(
  'rejects collection name %s',
  (name) => expect(CollectionName.safeParse(name).success).toBe(false),
)
const Note = z.object({ id: z.string(), sessionId: z.string() })
const notesTopic = defineCollectionQueryTopic({
  name: 'notes',
  scope: 'read',
  collection: 'notes',
  entity: Note,
  params: z.strictObject({ sessionId: z.string() }),
  match: (params, entity) => entity.sessionId === params.sessionId,
})
test('defines a parameterized topic over a collection', () => {
  expect(notesTopic.kind).toBe('topic')
  expect(notesTopic.name).toBe('notes')
  expect(notesTopic.scope).toBe('read')
  expect(notesTopic.collection).toBe('notes')
  expect(notesTopic.params.parse({ sessionId: 's' })).toEqual({ sessionId: 's' })
  expect(notesTopic.params.safeParse({}).success).toBe(false)
  expect(notesTopic.params.safeParse({ sessionId: 's', extra: 1 }).success).toBe(false)
})
test('reports whether a page of the collection has more items', () => {
  const snapshot = { items: [{ id: 'a', sessionId: 's' }], hasMore: true }
  expect(notesTopic.snapshot.parse(snapshot)).toEqual(snapshot)
  expect(notesTopic.snapshot.parse({ items: [], hasMore: false }).hasMore).toBe(false)
  expect(notesTopic.snapshot.safeParse({ items: [] }).success).toBe(false)
  expect(notesTopic.snapshot.safeParse({ items: [{ id: 'a' }], hasMore: false }).success).toBe(
    false,
  )
})
test('shares the delta shape of an unparameterized collection topic', () => {
  const delta = { upsert: [{ id: 'a', sessionId: 's' }], remove: ['b'] }
  expect(notesTopic.delta.parse(delta)).toEqual(delta)
  expect(notesTopic.delta.safeParse({ upsert: [{ id: 'a' }], remove: [] }).success).toBe(false)
})
test('selects the entities that belong to the parameters', () => {
  expect(notesTopic.match({ sessionId: 's' }, { id: 'a', sessionId: 's' })).toBe(true)
  expect(notesTopic.match({ sessionId: 's' }, { id: 'a', sessionId: 't' })).toBe(false)
})
test('rejects an invalid collection name when defining a parameterized topic', () =>
  expect(() =>
    defineCollectionQueryTopic({
      name: 'notes',
      scope: 'read',
      collection: 'Notes',
      entity: Note,
      params: z.strictObject({}),
      match: () => true,
    }),
  ).toThrow(z.ZodError))
