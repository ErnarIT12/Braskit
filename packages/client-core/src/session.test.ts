import { expect, it } from 'vitest'
import { defineCollectionTopic, defineDomainCommand } from '@braskit/contracts'
import { collectionTopic, createRpcServer, method } from '@braskit/rpc'
import { z } from 'zod'
import { createClientSession } from './index.ts'
import { fixture, serve } from './test/fake-websocket.ts'
it('publishes commands and resumes missed changes and pending calls', async () => {
  const f = fixture()
  const entity = z.object({ id: z.string() })
  const topic = defineCollectionTopic({
    name: 'entries',
    collection: 'entries',
    scope: 'read',
    entity,
  })
  const put = defineDomainCommand({ name: 'put', scope: 'write', input: entity })
  const items: { id: string }[] = []
  const calls: string[] = []
  let position = 0
  function publish(id: string) {
    items.push({ id })
    server.publish({
      position: ++position,
      ops: [{ op: 'upsert', collection: 'entries', entity: { id } }],
    })
  }
  const server = createRpcServer({
    position: () => position,
    topics: [collectionTopic(topic, { list: () => items })],
    methods: [
      method(put, ({ commandId, input }) => {
        calls.push(commandId)
        if (!items.some((item) => item.id === input.id)) publish(input.id)
        return { position }
      }),
    ],
  })
  let issued = 0
  const session = createClientSession({
    ...f.options,
    newId: () => '86692944-7975-441a-a580-' + String(++issued).padStart(12, '0'),
  })
  const store = session.collection(topic)
  await Promise.resolve()
  const first = f.sockets[0]!
  serve(first, server, f.token)
  await session.dispatch(put, { id: 'a' })
  expect(store.getState().ids).toEqual(['a'])
  const pending = session.dispatch(put, { id: 'b' })
  first.close()
  publish('c')
  const seqs: number[] = []
  store.subscribe((s) => seqs.push(s.seq))
  f.advance(250)
  await Promise.resolve()
  serve(f.sockets[1]!, server, f.token)
  await pending
  expect(issued).toBe(2)
  expect(calls[0]).not.toBe(calls[1])
  expect(calls).toHaveLength(3)
  expect(calls[2]).toBe(calls[1])
  expect(store.getState().ids).toEqual(['a', 'b', 'c'])
  expect(seqs.filter((seq) => seq === 3)).toHaveLength(1)
  session.dispose()
  expect(f.sockets.every((s) => s.closed)).toBe(true)
  expect(f.jobs.size).toBe(0)
})
