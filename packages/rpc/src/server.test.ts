import { test, expect, vi } from 'vitest'
import { z } from 'zod'
import {
  defineMethod,
  defineTopic,
  type JsonValue,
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
test('answers an unserializable result without closing the connection', async () => {
  const loose = defineMethod({ ...def, params: z.string(), result: z.unknown() })
  const link = setup(method(loose, (params) => (params === 'big' ? 1n : 'ok')))
  const failed = link.next()
  link.send({ ...call, params: 'big' })
  expect(await failed).toEqual({ type: 'result', id: 1, ok: false, error: internal })
  expect(link.close).not.toHaveBeenCalled()
  expect(link.logger.error).toHaveBeenCalledWith('RPC call failed', {
    cause: expect.any(TypeError),
  })
  const reply = link.next()
  link.send({ ...call, id: 2 })
  expect(await reply).toEqual({ type: 'result', id: 2, ok: true, value: 'ok' })
})
const internal = { code: 'internal', message: 'Internal error' }
// A topic whose schemas let through values that JSON cannot carry.
function looseTopic(name: string, values: { snapshot?: unknown; delta?: unknown } = {}) {
  const loose = defineTopic({
    name,
    scope: 'read',
    params: z.null(),
    snapshot: z.unknown(),
    delta: z.unknown(),
  })
  return topic(loose, {
    snapshot: () => values.snapshot ?? 0,
    delta: (_, batch) => values.delta ?? batch.position,
  })
}
const subscribe = (id: number, name: string) => ({
  type: 'subscribe',
  id,
  topic: name,
  params: null,
})
test('ends only the subscription whose snapshot cannot be serialized', () => {
  const cyclic: Record<string, unknown> = {}
  cyclic['self'] = cyclic
  const logger = { warn: vi.fn(), error: vi.fn() }
  const topics = [looseTopic('good'), looseTopic('cyclic', { snapshot: cyclic })]
  const server = createRpcServer({ methods: [], topics, position: () => 0, logger })
  const link = wire()
  server.connect(link.connection, session)
  link.send(subscribe(1, 'good'))
  link.send(subscribe(2, 'cyclic'))
  server.publish({ position: 1, ops: [] })
  expect(link.messages).toEqual([
    { type: 'snapshot', sub: 1, seq: 0, data: 0 },
    { type: 'sub_end', sub: 2, error: internal },
    { type: 'delta', sub: 1, seq: 1, data: 1 },
  ])
  expect(link.close).not.toHaveBeenCalled()
  expect(logger.error).toHaveBeenCalledWith('Subscription failed', {
    cause: expect.any(TypeError),
  })
})
test('ends only the subscription whose delta cannot be serialized', () => {
  const topics = [looseTopic('good'), looseTopic('big', { delta: 1n })]
  const server = createRpcServer({ methods: [], topics, position: () => 0 })
  const first = wire(),
    second = wire()
  server.connect(first.connection, session)
  server.connect(second.connection, session)
  first.send(subscribe(1, 'big'))
  first.send(subscribe(2, 'good'))
  second.send(subscribe(1, 'good'))
  expect(() => server.publish({ position: 1, ops: [] })).not.toThrow()
  server.publish({ position: 2, ops: [] })
  expect(first.messages.slice(2)).toEqual([
    { type: 'sub_end', sub: 1, error: internal },
    { type: 'delta', sub: 2, seq: 1, data: 1 },
    { type: 'delta', sub: 2, seq: 2, data: 2 },
  ])
  expect(second.messages.slice(1)).toEqual([
    { type: 'delta', sub: 1, seq: 1, data: 1 },
    { type: 'delta', sub: 1, seq: 2, data: 2 },
  ])
  expect(first.close).not.toHaveBeenCalled()
})
const cycle: unknown[] = []
cycle.push(cycle)
let deep: unknown = 0
for (let level = 0; level < 10_000; level++) deep = [deep]
test.each([
  ['a BigInt', { size: 1n }],
  ['a cycle', cycle],
  ['nesting the client cannot decode', deep],
])('drops error data holding %s', async (_, data) => {
  const link = setup(
    method(def, () => {
      throw new RpcFailure('rejected', 'x', data as JsonValue)
    }),
  )
  const reply = link.next()
  link.send(call)
  const error = { code: 'rejected', message: 'x' }
  expect(await reply).toEqual({ type: 'result', id: 1, ok: false, error })
  expect(link.close).not.toHaveBeenCalled()
})
test.each([
  ['a malformed message', 'not json'],
  ['a failed send', JSON.stringify(subscribe(1, 'missing'))],
])('survives a transport that throws on close after %s', (_, text) => {
  const link = wire()
  const logger = { warn: vi.fn(), error: vi.fn() }
  const cause = new Error('already closed')
  link.close.mockImplementation(() => {
    throw cause
  })
  const send = () => {
    throw new Error('socket closed')
  }
  const server = createRpcServer({ methods: [], topics: [], position: () => 0, logger })
  server.connect({ ...link.connection, send }, session)
  expect(() => link.raw(text)).not.toThrow()
  expect(logger.warn).toHaveBeenCalledWith('RPC close failed', { cause })
})

test('a per-connection lifetime is stable across methods and retires exactly once', async () => {
  const lifetimes: import('./server.ts').RpcConnectionLifetime[] = []
  const retire = vi.fn()
  const removed = vi.fn()
  const server = createRpcServer({
    methods: [
      method(def, (_input, ctx) => {
        lifetimes.push(ctx.connection)
        if (lifetimes.length === 1) {
          ctx.connection.onClose(retire)
          ctx.connection.onClose(removed)()
        }
        return 'ok'
      }),
    ],
    topics: [],
    position: () => 0,
  })
  const first = wire()
  const second = wire()
  server.connect(first.connection, session)
  server.connect(second.connection, session)
  for (const link of [first, first, second]) {
    const reply = link.next()
    link.send(call)
    expect(await reply).toMatchObject({ ok: true })
  }
  expect(lifetimes[0]).toBe(lifetimes[1])
  expect(lifetimes[0]).not.toBe(lifetimes[2])
  expect(lifetimes[0]!.isOpen()).toBe(true)
  first.raw('invalid')
  first.disconnect()
  expect(retire).toHaveBeenCalledTimes(1)
  expect(removed).not.toHaveBeenCalled()
  expect(lifetimes[0]!.isOpen()).toBe(false)
  expect(lifetimes[2]!.isOpen()).toBe(true)
  const after = vi.fn()
  lifetimes[0]!.onClose(after)
  expect(after).toHaveBeenCalledTimes(1)
  second.disconnect()
})
