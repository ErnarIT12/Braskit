import { createHub, type TopicHandler } from './hub.ts'
import {
  decodeRpcClientMessage,
  WS_CLOSE_BAD_MESSAGE,
  type CollectionOp,
  type SessionInfo,
  type Logger,
  type MethodDef,
  type RpcServerMessage,
  type RpcClientMessage,
  type Scope,
} from '@braskit/contracts'
import { validate, RpcFailure } from './errors.ts'
export { collectionTopic, topic, type TopicHandler } from './hub.ts'
export type CallContext = { session: SessionInfo }
export type PublishBatch = { position: number; ops: readonly CollectionOp[] }
export type RpcConnection = {
  send(text: string): void
  close(code: number, reason: string): void
  onMessage(listener: (text: string) => void): void
  onClose(listener: () => void): void
}
export type MethodHandler = {
  name: string
  scope: Scope
  invoke(params: unknown, ctx: CallContext): Promise<unknown>
}
export function method<P, R>(
  def: MethodDef<P, R>,
  handle: (params: P, ctx: CallContext) => R | Promise<R>,
): MethodHandler {
  return {
    name: def.name,
    scope: def.scope,
    async invoke(raw, ctx) {
      const params = validate(def.params, raw, 'bad_request')
      return validate(def.result, await handle(params, ctx), 'internal')
    },
  }
}
export interface RpcServer {
  connect(connection: RpcConnection, session: SessionInfo): void
  publish(batch: PublishBatch): void
}
export function createRpcServer(options: {
  methods: MethodHandler[]
  topics: TopicHandler[]
  position(): number
  bufferSize?: number
  logger?: Logger
}): RpcServer {
  const methods = new Map(options.methods.map((m) => [m.name, m]))
  const hub = createHub(options)
  return {
    publish: hub.publish,
    connect(connection, session) {
      let open = true
      function send(message: RpcServerMessage) {
        if (open) connection.send(JSON.stringify(message))
      }
      async function call(msg: Extract<RpcClientMessage, { type: 'call' }>) {
        try {
          const handler = methods.get(msg.method)
          if (!handler) throw new RpcFailure('unknown_method', 'Unknown method')
          if (!session.scopes.includes(handler.scope))
            throw new RpcFailure('forbidden', 'Forbidden')
          const value = await handler.invoke(msg.params, { session })
          send({ type: 'result', id: msg.id, ok: true, value })
        } catch (cause) {
          if (!(cause instanceof RpcFailure) || cause.code === 'internal')
            options.logger?.error('RPC call failed', { cause })
          const error =
            cause instanceof RpcFailure
              ? {
                  code: cause.code,
                  message: cause.message.slice(0, 500) || cause.code,
                  data: cause.data,
                }
              : { code: 'internal' as const, message: 'Internal error' }
          send({ type: 'result', id: msg.id, ok: false, error })
        }
      }
      const subscriptions = hub.connect({ session }, send)
      function close() {
        open = false
        subscriptions.close()
      }
      connection.onClose(close)
      connection.onMessage((text) => {
        if (!open) return
        const msg = decodeRpcClientMessage(text)
        if (!msg) {
          close()
          connection.close(WS_CLOSE_BAD_MESSAGE, 'Malformed message')
          return
        }
        if (msg.type === 'call') void call(msg)
        else subscriptions.receive(msg)
      })
    },
  }
}
