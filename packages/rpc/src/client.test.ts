import { test, expect } from 'vitest'
import { z } from 'zod'
import { defineMethod, type RpcClientMessage } from '@braskit/contracts'
import { createRpcClient } from './client.ts'
const def = defineMethod({
  name: 'number',
  scope: 'read',
  params: z.number().positive(),
  result: z.number(),
})
function setup() {
  const callbacks = new Set<() => void>()
  const client = createRpcClient({
    timers: {
      setTimeout: (fn) => {
        callbacks.add(fn)
        return fn
      },
      clearTimeout: (handle) => {
        for (const fn of callbacks) if (fn === handle) callbacks.delete(fn)
      },
    },
  })
  const messages: RpcClientMessage[] = []
  const attach = () => client.attach({ send: (text) => messages.push(JSON.parse(text)) })
  const receive = (msg: unknown) => client.receive(JSON.stringify(msg))
  return {
    client,
    messages,
    attach,
    receive,
    expire: () => {
      for (const fn of callbacks) fn()
    },
  }
}
test('rejects bad parameters locally', async () => {
  const h = setup()
  h.attach()
  await expect(h.client.call(def, -1)).rejects.toMatchObject({ code: 'bad_request' })
  expect(h.messages).toEqual([])
})
test.each([
  [42, true],
  ['wrong', false],
] as const)('checks response %s', async (value, valid) => {
  const h = setup()
  const call = h.client.call(def, 1)
  h.attach()
  h.client.receive('not json')
  h.receive({ type: 'result', id: h.messages[0]?.id, ok: true, value })
  if (valid) await expect(call).resolves.toBe(value)
  else await expect(call).rejects.toMatchObject({ code: 'internal' })
})
test('times out and ignores late replies', async () => {
  const h = setup()
  h.attach()
  const call = h.client.call(def, 1)
  h.expire()
  h.receive({ type: 'result', id: h.messages[0]?.id, ok: true, value: 2 })
  await expect(call).rejects.toMatchObject({ code: 'timeout' })
})
