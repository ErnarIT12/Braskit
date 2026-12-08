import { it, expect } from 'vitest'
import { createCollection, selectEntity, selectIds } from './collections.ts'
it('normalizes snapshots and applies ordered upserts and removals', () => {
  const c = createCollection<{ id: string; v: number }>()
  c.snapshot(
    {
      items: [
        { id: '7', v: 1 },
        { id: '2', v: 2 },
      ],
    },
    3,
  )
  expect(selectIds(c.store.getState())).toEqual(['7', '2'])
  c.delta(
    {
      upsert: [
        { id: '2', v: 3 },
        { id: '__proto__', v: 0 },
      ],
      remove: ['7'],
    },
    4,
  )
  expect(c.store.getState()).toMatchObject({ status: 'ready', ids: ['2', '__proto__'], seq: 4 })
  expect(selectEntity('2')(c.store.getState())).toEqual({ id: '2', v: 3 })
  expect(selectEntity('constructor')(c.store.getState())).toBeUndefined()
})
it('preserves untouched entities and id order by reference', () => {
  const c = createCollection(),
    b = { id: 'b' }
  c.snapshot({ items: [{ id: 'a' }, b] }, 1)
  const ids = c.store.getState().ids
  c.delta({ upsert: [{ id: 'a', v: 1 }], remove: [] }, 2)
  expect(c.store.getState().byId.b).toBe(b)
  expect(c.store.getState().ids).toBe(ids)
  c.delta({ upsert: [{ id: 'c' }], remove: [] }, 3)
  expect(c.store.getState().ids).not.toBe(ids)
})
