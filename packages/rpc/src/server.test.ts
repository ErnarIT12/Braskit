import { test, expect, vi } from 'vitest'
import { z } from 'zod'
import {
  defineMethod,
  defineTopic,
  type RpcServerMessage,
  type SessionInfo,
} from '@braskit/contracts'
import { createRpcServer, method, topic, type RpcConnection, type MethodHandler } from './server.ts'
import { RpcFailure, validate } from './errors.ts'
function wire() {
  let receive = (text: string) => {
      void text
    },
    disconnect = () => {}
  const messages: RpcServerMessage[] = []
  const close = vi.fn()
  const connection: RpcConnection = {
    send: (text) => messages.push(JSON.parse(text)),
    close,
    onMessage: (fn) => {
      receive = fn
    },
    onClose: (fn) => {
      disconnect = fn
    },
  }
  return {
    connection,
    messages,
    close,
    raw: (text: string) => receive(text),
    send: (value: unknown) => receive(JSON.stringify(value)),
    disconnect: () => disconnect(),
  }
}
const def = defineMethod({
  name: 'echo',
  scope: 'read',
  params: z.json(),
  result: z.string().min(1),
})
const session: SessionInfo = { id: 's', scopes: ['read'] }
function setup(handler: MethodHandler) {
  const link = wire()
  createRpcServer({ methods: [handler], topics: [], position: () => 0 }).connect(
    link.connection,
    session,
  )
  return link
}
const call = { type: 'call', id: 1, method: 'echo', params: 'x' }
test('scope precedes parameter validation', async () => {
  const link = setup(method({ ...def, scope: 'write', params: z.number() }, () => 'ok'))
  link.send(call)
  await Promise.resolve()
  expect(link.messages[0]).toMatchObject({ error: { code: 'forbidden' } })
})
test('validates results', async () => {
  const link = setup(method(def, () => ''))
  link.send(call)
  await vi.waitFor(() => expect(link.messages[0]).toMatchObject({ error: { code: 'internal' } }))
})
test('rejects deeply nested params and keeps processing calls', async () => {
  const link = setup(method(def, () => 'ok'))
  link.raw(
    '{"type":"call","id":1,"method":"echo","params":' + '['.repeat(10000) + ']'.repeat(10000) + '}',
  )
  link.send(call)
  await vi.waitFor(() => expect(link.messages).toHaveLength(2))
  expect(link.messages).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ error: expect.objectContaining({ code: 'bad_request' }) }),
      expect.objectContaining({ value: 'ok' }),
    ]),
  )
  expect(link.close).not.toHaveBeenCalled()
})
test('drops late responses', async () => {
  const pending = Promise.withResolvers<string>()
  const link = setup(method(def, () => pending.promise))
  link.send(call)
  link.disconnect()
  pending.resolve('ok')
  await pending.promise
  await Promise.resolve()
  expect(link.messages).toEqual([])
})
test.each([
  [
    new RpcFailure('rejected', 'Project already added', { reason: 'project_path_exists' }),
    { code: 'rejected', message: 'Project already added', data: { reason: 'project_path_exists' } },
  ],
  [new Error('boom C:/secret'), { code: 'internal', message: 'Internal error' }],
  [new RpcFailure('internal', 'C:/secret'), { code: 'internal', message: 'Internal error' }],
] as const)('maps handler errors', async (cause, error) => {
  const link = setup(
    method(def, () => {
      throw cause
    }),
  )
  link.send(call)
  await vi.waitFor(() =>
    expect(link.messages).toEqual([{ type: 'result', id: 1, ok: false, error }]),
  )
})
test('closes malformed input', () => {
  const link = setup(method(def, () => 'ok'))
  link.raw('not json')
  expect(link.close).toHaveBeenCalledWith(4400, expect.any(String))
})
test('closes the connection when a reply cannot be sent', async () => {
  const link = wire()
  const logger = { warn: vi.fn(), error: vi.fn() }
  const cause = new Error('socket closed')
  const send = vi.fn(() => {
    throw cause
  })
  const closed = Promise.withResolvers<void>()
  link.close.mockImplementation(() => closed.resolve())
  const handlers = [method(def, () => 'ok')]
  const server = createRpcServer({ methods: handlers, topics: [], position: () => 0, logger })
  server.connect({ ...link.connection, send }, session)
  link.send(call)
  await closed.promise
  expect(send).toHaveBeenCalledTimes(1)
  expect(link.close).toHaveBeenCalledWith(1011, 'Internal error')
  expect(logger.error).toHaveBeenCalledWith('RPC send failed', { cause })
})
test('keeps publishing to other connections when one cannot send', () => {
  const ticks = defineTopic({
    name: 'ticks',
    scope: 'read',
    params: z.null(),
    snapshot: z.number(),
    delta: z.number(),
  })
  const handler = topic(ticks, { snapshot: () => 0, delta: (_, batch) => batch.position })
  const server = createRpcServer({ methods: [], topics: [handler], position: () => 0 })
  const broken = wire(),
    healthy = wire()
  let failing = false
  const send = vi.fn((text: string) => {
    if (failing) throw new Error('socket closed')
    broken.connection.send(text)
  })
  broken.close.mockImplementation(() => {
    throw new Error('already closed')
  })
  server.connect({ ...broken.connection, send }, session)
  server.connect(healthy.connection, session)
  for (const link of [broken, healthy])
    link.send({ type: 'subscribe', id: 1, topic: 'ticks', params: null })
  failing = true
  expect(() => server.publish({ position: 1, ops: [] })).not.toThrow()
  expect(healthy.messages.at(-1)).toEqual({ type: 'delta', sub: 1, seq: 1, data: 1 })
  expect(broken.close).toHaveBeenCalledWith(1011, 'Internal error')
  server.publish({ position: 2, ops: [] })
  expect(send).toHaveBeenCalledTimes(2)
})
const refinementBug = new RangeError('refinement bug')
test.each([
  ['a rejected value', z.number(), expect.any(z.ZodError)],
  [
    'a throwing schema',
    z.string().refine(() => {
      throw refinementBug
    }),
    refinementBug,
  ],
])('keeps %s as the cause of an internal error', (_, schema, cause) => {
  let failure: unknown
  try {
    validate<unknown>(schema, 'x', 'internal')
  } catch (thrown) {
    failure = thrown
  }
  expect(failure).toBeInstanceOf(RpcFailure)
  expect(failure).toMatchObject({ code: 'internal', message: 'Internal error' })
  expect((failure as RpcFailure).cause).toEqual(cause)
})
