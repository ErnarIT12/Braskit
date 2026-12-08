import { expect, test } from 'vitest'
import { z } from 'zod'
import { CollectionOp, defineCollectionTopic } from './collections.ts'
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
  expect(topic.snapshot.parse({ items: [{ id: 'a' }] })).toEqual({ items: [{ id: 'a' }] })
  expect(topic.delta.parse({ upsert: [], remove: ['a'] })).toEqual({ upsert: [], remove: ['a'] })
})
