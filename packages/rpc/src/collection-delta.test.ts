import { test, expect } from 'vitest'
import { collectDelta } from './collection-delta.ts'
const up = (n: number) => ({
  op: 'upsert' as const,
  collection: 'projects',
  entity: { id: 'x', n },
})
const remove = { op: 'remove' as const, collection: 'projects', id: 'x' }
test('last operation wins for each id', () => {
  expect(collectDelta([up(1), up(2)], 'projects')).toEqual({ upsert: [up(2).entity], remove: [] })
  expect(collectDelta([up(1), remove], 'projects')).toEqual({ upsert: [], remove: ['x'] })
  expect(collectDelta([remove, up(2)], 'projects')).toEqual({ upsert: [up(2).entity], remove: [] })
  expect(collectDelta([remove], 'tasks')).toBeNull()
})
