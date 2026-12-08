import { it, expect } from 'vitest'
import { createCollection, selectEntity, selectIds, optimistic } from './collections.ts'
import { createClientSession, RpcCallError } from './index.ts'
import { fixture, welcome } from './test/fake-websocket.ts'
import { defineCollectionTopic, addProject } from '@braskit/contracts'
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
it('sends a command envelope and preserves rejection data', async () => {
  const f = fixture(),
    s = createClientSession(f.options)
  await Promise.resolve()
  const socket = f.sockets[0]!
  socket.message(welcome)
  const input = { path: '/example' }
  const call = s.dispatch(addProject, input)
  expect(JSON.parse(socket.sent[0]!)).toMatchObject({
    type: 'call',
    method: addProject.name,
    params: { commandId: f.options.newId(), input },
  })
  socket.message({
    type: 'result',
    ok: false,
    id: 1,
    error: { code: 'rejected', message: 'Rejected', data: { reason: 'not_found' } },
  })
  await expect(call).rejects.toBeInstanceOf(RpcCallError)
  await expect(call).rejects.toMatchObject({ data: { reason: 'not_found' } })
  s.dispose()
  expect(socket.closed).toBe(true)
  expect(f.jobs.size).toBe(0)
})
it.each([true, false])(
  'merges authoritative deltas under an optimistic change, success=%s',
  async (ok) => {
    const f = fixture(),
      s = createClientSession(f.options),
      store = s.collection(topic)
    await Promise.resolve()
    const socket = f.sockets[0]!
    socket.message(welcome)
    socket.message({ type: 'snapshot', sub: 1, seq: 0, data: { items: [{ id: 'old' }] } })
    const call = s.dispatch(
      addProject,
      { path: '/x' },
      { optimistic: [optimistic(topic, { remove: ['old'], upsert: [{ id: 'new' }] })] },
    )
    expect(store.getState().ids).toEqual(['new'])
    await Promise.resolve()
    expect(store.getState().ids).toEqual(['new'])
    const seen: string[][] = []
    store.subscribe((state) => seen.push([...state.ids]))
    socket.message({
      type: 'delta',
      sub: 1,
      seq: 1,
      data: {
        upsert: ok ? [{ id: 'other' }, { id: 'new' }] : [{ id: 'other' }],
        remove: ok ? ['old'] : [],
      },
    })
    expect(store.getState().ids).toContain('other')
    socket.message(
      ok
        ? { type: 'result', ok, id: 2, value: { position: 1, projectId: f.options.newId() } }
        : { type: 'result', ok, id: 2, error: { code: 'rejected', message: 'Denied' } },
    )
    if (ok) {
      await call
      expect(seen.every((ids) => ids.includes('new') && !ids.includes('old'))).toBe(true)
    } else {
      await expect(call).rejects.toBeInstanceOf(RpcCallError)
      expect(store.getState().ids).toEqual(['old', 'other'])
    }
    s.dispose()
    expect(socket.closed).toBe(true)
    expect(f.jobs.size).toBe(0)
  },
)
it.each(['loading', 'failed', 'ended', 'ready'])(
  'preserves collection lifecycle across manual reconnect: %s',
  async (phase) => {
    const f = fixture(),
      s = createClientSession(f.options),
      store = s.collection(topic)
    await Promise.resolve()
    const socket = f.sockets[0]!
    socket.message(welcome)
    if (phase !== 'loading')
      socket.message({ type: 'snapshot', sub: 1, seq: 1, data: { items: [] } })
    if (phase === 'failed')
      socket.message({ type: 'sub_end', sub: 1, error: { code: 'forbidden', message: 'Denied' } })
    if (phase === 'ended') socket.message({ type: 'sub_end', sub: 1 })
    const before = store.getState()
    if (phase === 'ended') expect(before.status).toBe('stale')
    s.reconnectNow()
    if (phase === 'ready') expect(store.getState().status).toBe('stale')
    else expect(store.getState()).toBe(before)
    await Promise.resolve()
    const next = f.sockets[1]!
    next.message(welcome)
    expect(s.collection(topic)).toBe(store)
    expect(next.sent).toHaveLength(phase === 'failed' || phase === 'ended' ? 0 : 1)
    s.dispose()
    expect(f.jobs.size).toBe(0)
    expect(f.sockets.every((x) => x.closed)).toBe(true)
  },
)
it('retains the newer layer after the older command settles and through a base delta', async () => {
  const f = fixture(),
    s = createClientSession(f.options),
    store = s.collection(topic)
  await Promise.resolve()
  const socket = f.sockets[0]!
  socket.message(welcome)
  socket.message({ type: 'snapshot', sub: 1, seq: 0, data: { items: [{ id: 'a' }] } })
  const first = s.dispatch(
    addProject,
    { path: '/1' },
    { optimistic: [optimistic(topic, { remove: ['a'] })] },
  )
  const second = s.dispatch(
    addProject,
    { path: '/2' },
    { optimistic: [optimistic(topic, { upsert: [{ id: 'a' }] })] },
  )
  socket.message({ type: 'delta', sub: 1, seq: 1, data: { remove: ['a'], upsert: [{ id: 'b' }] } })
  await Promise.resolve()
  expect(store.getState().ids).toEqual(['b', 'a'])
  socket.message({
    type: 'result',
    id: 2,
    ok: true,
    value: { position: 1, projectId: f.options.newId() },
  })
  await first
  expect(store.getState().ids).toEqual(['b', 'a'])
  socket.message({
    type: 'result',
    id: 3,
    ok: false,
    error: { code: 'rejected', message: 'Denied' },
  })
  await expect(second).rejects.toBeInstanceOf(RpcCallError)
  expect(store.getState().ids).toEqual(['b'])
  s.dispose()
  expect(f.jobs.size).toBe(0)
  expect(socket.closed).toBe(true)
})
it('ignores a patch for an unopened collection', async () => {
  const f = fixture(),
    s = createClientSession(f.options)
  await Promise.resolve()
  const socket = f.sockets[0]!
  socket.message(welcome)
  const call = s.dispatch(
    addProject,
    { path: '/x' },
    { optimistic: [optimistic(topic, { upsert: [{ id: 'a' }] })] },
  )
  expect(socket.sent.map((text) => JSON.parse(text).type)).toEqual(['call'])
  expect(s.collection(topic).getState().ids).toEqual([])
  socket.message({
    type: 'result',
    id: 1,
    ok: true,
    value: { position: 0, projectId: f.options.newId() },
  })
  await call
  s.dispose()
  expect(socket.closed).toBe(true)
  expect(f.jobs.size).toBe(0)
})
