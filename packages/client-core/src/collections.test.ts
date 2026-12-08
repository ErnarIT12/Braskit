import { it, expect } from 'vitest'
import { createCollection, selectEntity, selectIds } from './collections.ts'
import { createClientSession } from './index.ts'
import { fixture, welcome } from './test/fake-websocket.ts'
import { defineCollectionTopic } from '@braskit/contracts'
import { z } from 'zod'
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
const topic = defineCollectionTopic({
  name: 'things',
  collection: 'things',
  scope: 'read',
  entity: z.object({ id: z.string() }),
})
it('subscribes once, marks stale and handles resumed and end', async () => {
  const f = fixture(),
    s = createClientSession(f.options)
  const store = s.collection(topic)
  expect(s.collection(topic)).toBe(store)
  await Promise.resolve()
  const socket = f.sockets[0]!
  socket.message(welcome)
  expect(socket.sent).toHaveLength(1)
  socket.message({ type: 'snapshot', sub: 1, seq: 0, data: { items: [] } })
  expect(store.getState().status).toBe('ready')
  socket.close()
  expect(store.getState().status).toBe('stale')
  f.advance(250)
  await Promise.resolve()
  const next = f.sockets[1]!
  next.message(welcome)
  next.message({ type: 'resumed', sub: 1, from: 0 })
  expect(store.getState().status).toBe('ready')
  next.message({ type: 'sub_end', sub: 1, error: { code: 'forbidden', message: 'Denied' } })
  expect(store.getState()).toMatchObject({ status: 'error', error: { code: 'forbidden' } })
  s.dispose()
  expect(f.sockets.every((x) => x.closed)).toBe(true)
  expect(f.jobs.size).toBe(0)
})
