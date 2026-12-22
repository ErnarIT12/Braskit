import { getReviewAvailability, type Scope } from '@braskit/contracts'
import type { CoreStorage, EventCore } from '@braskit/core'
import { createRpcServer, type RpcConnection } from '@braskit/rpc'
import { expect, test, vi } from 'vitest'
import type { AgentProvider } from './provider.ts'
import { agentMethods } from './rpc.ts'

async function status(scopes: Scope[], provider: AgentProvider | undefined, params: unknown = {}) {
  const handler: ProxyHandler<object> = {
    get() {
      throw new Error('Configuration must not query application data')
    },
  }
  const blocked = new Proxy({}, handler)
  const reply = Promise.withResolvers<unknown>()
  let receive!: (request: string) => void
  const server = createRpcServer({
    methods: agentMethods(blocked as EventCore, blocked as CoreStorage, provider),
    topics: [],
    position: () => 0,
  })
  const connection: RpcConnection = {
    send: (wire) => reply.resolve(JSON.parse(wire)),
    close() {},
    onClose() {},
    onMessage: (fn) => {
      receive = fn
    },
  }
  server.connect(connection, { id: 'fixture', scopes })
  receive(JSON.stringify({ type: 'call', id: 1, method: getReviewAvailability.name, params }))
  return reply.promise
}

test('reports only the initialized OpenAI Review provider without running it', async () => {
  const run = vi.fn(async () => 'unused')
  const reply = (configured: boolean) => ({
    type: 'result',
    id: 1,
    ok: true,
    value: { configured },
  })
  expect(await status(['read'], undefined)).toEqual(reply(false))
  expect(await status(['read'], { id: 'codex', run })).toEqual(reply(false))
  expect(await status(['read'], { id: 'openai-review', run })).toEqual(reply(true))
  expect(run).not.toHaveBeenCalled()
})

test('configuration is read-scoped and accepts only empty parameters', async () => {
  const run = vi.fn(async () => 'unused')
  const provider = { id: 'openai-review', run } as const
  expect(await status(['write'], provider)).toMatchObject({
    ok: false,
    error: { code: 'forbidden' },
  })
  expect(await status(['read'], provider, { extra: true })).toMatchObject({
    ok: false,
    error: { code: 'bad_request' },
  })
  expect(run).not.toHaveBeenCalled()
})
