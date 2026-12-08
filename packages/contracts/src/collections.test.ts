import { expect, test } from 'vitest'
import { z } from 'zod'
import { CollectionName, CollectionOp, defineCollectionTopic } from './collections.ts'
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
