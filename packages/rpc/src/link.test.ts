import { test, expect, vi } from 'vitest'
import { defineMethod, defineTopic } from '@braskit/contracts'
import { z } from 'zod'
import { createRpcClient, createRpcServer, method, topic } from './index.ts'
test('calls and resumes over an in-memory transport', async () => {
  const echo = defineMethod({ name: 'echo', scope: 'read', params: z.string(), result: z.string() })
  const ticks = defineTopic({
    name: 'ticks',
    scope: 'read',
    params: z.null(),
    snapshot: z.number(),
    delta: z.number(),
  })
  let pos = 0
  const server = createRpcServer({
    position: () => pos,
    methods: [method(echo, (p) => p)],
    topics: [topic(ticks, { snapshot: () => pos, delta: (_, batch) => batch.position })],
  })
  const client = createRpcClient({ timers: { setTimeout: vi.fn(), clearTimeout: vi.fn() } })
  function connect() {
    let deliver = (_text: string) => {},
      disconnect = () => {}
    server.connect(
      {
        send: (text) => client.receive(text),
        close: vi.fn(),
        onMessage: (fn) => {
          deliver = fn
        },
        onClose: (fn) => {
          disconnect = fn
        },
      },
      { id: 's', scopes: ['read'] },
    )
    client.attach({ send: deliver })
    return () => {
      client.detach()
      disconnect()
    }
  }
  const disconnect = connect()
  await expect(client.call(echo, 'hello')).resolves.toBe('hello')
  const snapshot = vi.fn(),
    delta = vi.fn(),
    resumed = vi.fn()
  client.subscribe(ticks, null, { snapshot, delta, resumed })
  const publish = () => server.publish({ position: ++pos, ops: [] })
  publish()
  disconnect()
  publish()
  expect(delta.mock.calls).toEqual([[1, 1]])
  connect()
  expect(snapshot.mock.calls).toEqual([[0, 0]])
  expect(resumed.mock.calls).toEqual([[1]])
  expect(delta.mock.calls).toEqual([
    [1, 1],
    [2, 2],
  ])
})
