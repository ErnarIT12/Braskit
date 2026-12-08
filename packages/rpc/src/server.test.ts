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
  const waiting: ((message: RpcServerMessage) => void)[] = []
  const close = vi.fn()
  const connection: RpcConnection = {
    send: (text) => {
      const message: RpcServerMessage = JSON.parse(text)
      messages.push(message)
      waiting.shift()?.(message)
    },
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
    // Resolves on the next send. Ask before triggering it: some replies are synchronous.
    next: () => new Promise<RpcServerMessage>((resolve) => waiting.push(resolve)),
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
  const logger = { warn: vi.fn(), error: vi.fn() }
  createRpcServer({ methods: [handler], topics: [], position: () => 0, logger }).connect(
    link.connection,
    session,
  )
  return { ...link, logger }
}
const call = { type: 'call', id: 1, method: 'echo', params: 'x' }
test('scope precedes parameter validation', async () => {
  const link = setup(method({ ...def, scope: 'write', params: z.number() }, () => 'ok'))
  const reply = link.next()
  link.send(call)
  expect(await reply).toMatchObject({ error: { code: 'forbidden' } })
})
test('rejects unknown methods', async () => {
  const link = setup(method(def, () => 'ok'))
  const reply = link.next()
  link.send({ ...call, method: 'missing' })
  expect(await reply).toMatchObject({ id: 1, ok: false, error: { code: 'unknown_method' } })
})
test('names invalid fields of object params within the message limit', async () => {
  const params = z.object({ filter: z.record(z.string(), z.number()) })
  const link = setup(method({ ...def, params }, () => 'ok'))
  const filter = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`field${i}`, 'x']))
  const reply = link.next()
  link.send({ ...call, params: { filter } })
  const message = await reply
  expect(message).toMatchObject({
    error: { code: 'bad_request', message: expect.stringContaining('filter.field0: ') },
  })
  expect(message).toHaveProperty('error.message.length', 500)
})
test('validates results and logs the failure', async () => {
  const link = setup(method(def, () => ''))
  const reply = link.next()
  link.send(call)
  expect(await reply).toMatchObject({ error: { code: 'internal' } })
  expect(link.logger.error).toHaveBeenCalledWith('RPC call failed', {
    cause: expect.any(RpcFailure),
  })
})
test('rejects deeply nested params and keeps processing calls', async () => {
  const link = setup(method(def, () => 'ok'))
  const replies = Promise.all([link.next(), link.next()])
  link.raw(
    '{"type":"call","id":1,"method":"echo","params":' + '['.repeat(10000) + ']'.repeat(10000) + '}',
  )
  link.send(call)
  await replies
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
  const handler = method(def, (params) => (params === 'slow' ? pending.promise : 'ok'))
  const server = createRpcServer({ methods: [handler], topics: [], position: () => 0 })
  const gone = wire(),
    witness = wire()
  server.connect(gone.connection, session)
  server.connect(witness.connection, session)
  gone.send({ ...call, params: 'slow' })
  gone.disconnect()
  pending.resolve('late')
  // Calls with ready results finish in order, so this reply comes after the late one.
  const reply = witness.next()
  witness.send(call)
  await reply
  expect(gone.messages).toEqual([])
})
test.each([
  [
    new RpcFailure('rejected', 'Project already added', { reason: 'project_path_exists' }),
    { code: 'rejected', message: 'Project already added', data: { reason: 'project_path_exists' } },
    false,
  ],
  [new Error('boom C:/secret'), { code: 'internal', message: 'Internal error' }, true],
  [new RpcFailure('internal', 'C:/secret'), { code: 'internal', message: 'Internal error' }, true],
] as const)('maps handler errors', async (cause, error, logged) => {
  const link = setup(
    method(def, () => {
      throw cause
    }),
  )
  const reply = link.next()
  link.send(call)
  expect(await reply).toEqual({ type: 'result', id: 1, ok: false, error })
  expect(link.logger.error.mock.calls).toEqual(logged ? [['RPC call failed', { cause }]] : [])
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
