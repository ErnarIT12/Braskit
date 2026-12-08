import { test, expect, vi } from 'vitest'
import { z } from 'zod'
import { defineMethod, type RpcServerMessage } from '@braskit/contracts'
import { createRpcServer, method, type RpcConnection, type MethodHandler } from './server.ts'
import { RpcFailure } from './errors.ts'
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
function setup(handler: MethodHandler) {
  const link = wire()
  createRpcServer({ methods: [handler], topics: [], position: () => 0 }).connect(link.connection, {
    id: 's',
    scopes: ['read'],
  })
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
