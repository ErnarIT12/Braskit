import { createHub, type TopicHandler } from './hub.ts'
import {
  decodeRpcClientMessage,
  WS_CLOSE_BAD_MESSAGE,
  WS_CLOSE_SLOW_CONSUMER,
  type CollectionOp,
  type SessionInfo,
  type Logger,
  type MethodDef,
  type RpcServerMessage,
  type RpcClientMessage,
  type Scope,
} from '@braskit/contracts'
import { validate, toRpcError, RpcFailure } from './errors.ts'
export {
  collectionQueryTopic,
  collectionTopic,
  liveTopic,
  topic,
  type TopicHandler,
} from './hub.ts'
/** A single authenticated transport, not a reusable session identifier. */
export type RpcConnectionLifetime = {
  isOpen(): boolean
  onClose(listener: () => void): () => void
}
export type CallContext = { session: SessionInfo; connection: RpcConnectionLifetime }
export type PublishBatch = { position: number; ops: readonly CollectionOp[] }
export type RpcConnection = {
  send(text: string): void
  bufferedAmount?(): number
  isOpen?(): boolean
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
  publishLive(name: string, key: string, patch: unknown): void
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
    publishLive: hub.publishLive,
    connect(connection, session) {
      let open = true
      const retirement = new Set<() => void>()
      const lifetime: RpcConnectionLifetime = {
        isOpen: () => open && (connection.isOpen?.() ?? true),
        onClose(listener) {
          if (!lifetime.isOpen()) {
            listener()
            return () => {}
          }
          retirement.add(listener)
          return () => void retirement.delete(listener)
        },
      }
      const ctx: CallContext = { session, connection: lifetime }
      function closeConnection(code: number, reason: string) {
        try {
          connection.close(code, reason)
        } catch (cause) {
          options.logger?.warn('RPC close failed', { cause })
        }
      }
      function send(message: RpcServerMessage, livePreview = false) {
        if (!lifetime.isOpen()) {
          close()
          return
        }
        // Outside the try: a value that cannot be serialized is the handler's failure,
        // reported by the caller. Only the transport costs the connection.
        const text = JSON.stringify(message)
        // Preview updates are never queued indefinitely for a slow reader. A new
        // connection can take a current live snapshot instead of replaying text.
        if (livePreview && (connection.bufferedAmount?.() ?? 0) + text.length * 3 > 512 * 1024) {
          close()
          closeConnection(WS_CLOSE_SLOW_CONSUMER, 'Slow live consumer')
          return
        }
        try {
          connection.send(text)
        } catch (cause) {
          // The stream now has a gap, so drop the connection and let the client resume.
          options.logger?.error('RPC send failed', { cause })
          close()
          closeConnection(1011, 'Internal error')
        }
      }
      async function call(msg: Extract<RpcClientMessage, { type: 'call' }>) {
        try {
          const handler = methods.get(msg.method)
          if (!handler) throw new RpcFailure('unknown_method', 'Unknown method')
          if (!session.scopes.includes(handler.scope))
            throw new RpcFailure('forbidden', 'Forbidden')
          const value = await handler.invoke(msg.params, ctx)
          send({ type: 'result', id: msg.id, ok: true, value })
        } catch (cause) {
          const error = toRpcError(cause)
          if (error.code === 'internal') options.logger?.error('RPC call failed', { cause })
          send({ type: 'result', id: msg.id, ok: false, error })
        }
      }
      const subscriptions = hub.connect(ctx, send)
      function close() {
        if (!open) return
        open = false
        subscriptions.close()
        const listeners = Array.from(retirement)
        retirement.clear()
        for (const listener of listeners) {
          try {
            listener()
          } catch {
            // Borrowed lifetime callbacks cannot prevent any other retirement or log their data.
          }
        }
      }
      connection.onClose(close)
      connection.onMessage((text) => {
        if (!lifetime.isOpen()) {
          close()
          return
        }
        const msg = decodeRpcClientMessage(text)
        if (!msg) {
          close()
          closeConnection(WS_CLOSE_BAD_MESSAGE, 'Malformed message')
          return
        }
        if (msg.type === 'call') void call(msg)
        else subscriptions.receive(msg)
      })
    },
  }
}
