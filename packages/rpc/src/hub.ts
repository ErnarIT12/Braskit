import { collectDelta } from './collection-delta.ts'
import type {
  CollectionDelta,
  CollectionPage,
  CollectionQueryTopicDef,
  CollectionTopicDef,
  Entity,
  TopicDef,
  Scope,
  Logger,
  LiveTopicDef,
  RpcClientMessage,
  RpcServerMessage,
} from '@braskit/contracts'
import type { CallContext, PublishBatch } from './server.ts'
import { validate, toRpcError, RpcFailure } from './errors.ts'
type Subscription = { snapshot(): unknown } & (
  | { kind: 'delta'; delta(batch: PublishBatch): unknown }
  | { kind: 'live'; name: string; key: string; patch(raw: unknown): unknown }
)
export type TopicHandler = {
  name: string
  scope: Scope
  bind(raw: unknown, ctx: CallContext): Subscription
}
export function topic<P, S, D>(
  def: TopicDef<P, S, D>,
  impl: { snapshot(p: P, ctx: CallContext): S; delta(p: P, b: PublishBatch): D | null },
): TopicHandler {
  return {
    name: def.name,
    scope: def.scope,
    bind(raw, ctx) {
      const params = validate(def.params, raw, 'bad_request')
      return {
        kind: 'delta',
        snapshot: () => validate(def.snapshot, impl.snapshot(params, ctx), 'internal'),
        delta(batch) {
          const value = impl.delta(params, batch)
          return value === null ? null : validate(def.delta, value, 'internal')
        },
      }
    },
  }
}
export function liveTopic<P, S, L>(
  def: LiveTopicDef<P, S, L>,
  impl: { key(p: P): string; snapshot(p: P): S },
): TopicHandler {
  return {
    name: def.name,
    scope: def.scope,
    bind(raw) {
      const params = validate(def.params, raw, 'bad_request')
      return {
        kind: 'live',
        name: def.name,
        key: impl.key(params),
        snapshot: () => validate(def.snapshot, impl.snapshot(params), 'internal'),
        patch: (value) => validate(def.live, value, 'internal'),
      }
    },
  }
}

export function createHub(options: {
  topics: TopicHandler[]
  position(): number
  bufferSize?: number
  logger?: Logger
}) {
  const topics = new Map(options.topics.map((t) => [t.name, t]))
  const buffer: PublishBatch[] = []
  let floor = options.position()
  const capacity = options.bufferSize ?? 2048
  const sinks = new Set<(batch: PublishBatch) => void>()
  const liveSinks = new Set<(name: string, key: string, patch: unknown) => void>()
  return {
    publish(batch: PublishBatch) {
      buffer.push(batch)
      if (buffer.length > capacity) floor = buffer.shift()!.position
      for (const deliver of sinks) deliver(batch)
    },
    publishLive(name: string, key: string, patch: unknown) {
      for (const deliver of liveSinks) deliver(name, key, patch)
    },
    connect(ctx: CallContext, send: (m: RpcServerMessage, livePreview?: boolean) => void) {
      const subs = new Map<number, Subscription>()
      function end(sub: number, cause: unknown) {
        subs.delete(sub)
        const error = toRpcError(cause)
        if (error.code === 'internal') options.logger?.error('Subscription failed', { cause })
        send({ type: 'sub_end', sub, error })
      }
      function deliver(sub: number, subscription: Subscription, batch: PublishBatch) {
        if (subscription.kind !== 'delta') return
        try {
          const data = subscription.delta(batch)
          if (data !== null) send({ type: 'delta', sub, data, seq: batch.position })
        } catch (cause) {
          end(sub, cause)
        }
      }
      function publish(batch: PublishBatch) {
        for (const [sub, subscription] of subs) deliver(sub, subscription, batch)
      }
      function publishLive(name: string, key: string, patch: unknown) {
        for (const [sub, subscription] of subs) {
          if (
            subscription.kind !== 'live' ||
            subscription.name !== name ||
            subscription.key !== key
          )
            continue
          try {
            send({ type: 'live', sub, data: subscription.patch(patch) }, true)
          } catch (cause) {
            end(sub, cause)
          }
        }
      }
      sinks.add(publish)
      liveSinks.add(publishLive)
      return {
        close() {
          sinks.delete(publish)
          liveSinks.delete(publishLive)
          subs.clear()
        },
        receive(msg: Exclude<RpcClientMessage, { type: 'call' }>) {
          const sub = msg.id
          if (msg.type === 'unsubscribe') {
            subs.delete(sub)
            return
          }
          try {
            const handler = topics.get(msg.topic)
            if (!handler) throw new RpcFailure('unknown_topic', 'Unknown topic')
            if (!ctx.session.scopes.includes(handler.scope))
              throw new RpcFailure('forbidden', 'Forbidden')
            if (subs.has(sub) || subs.size >= 256)
              throw new RpcFailure('bad_request', 'Duplicate or excess subscription')
            const subscription = handler.bind(msg.params, ctx)
            const position = options.position()
            if (subscription.kind === 'live') {
              // Capture before listening: changes made during snapshot construction
              // belong to that snapshot, not to a live message ahead of it.
              const data = subscription.snapshot()
              subs.set(sub, subscription)
              send({ type: 'snapshot', seq: position, sub, data }, true)
              return
            }
            subs.set(sub, subscription)
            if (
              msg.resumeFrom !== undefined &&
              msg.resumeFrom >= floor &&
              msg.resumeFrom <= position
            ) {
              send({ type: 'resumed', sub, from: msg.resumeFrom })
              for (const batch of buffer) {
                if (subs.get(sub) !== subscription) break
                if (batch.position > msg.resumeFrom) deliver(sub, subscription, batch)
              }
              return
            }
            send({ type: 'snapshot', seq: position, sub, data: subscription.snapshot() })
          } catch (cause) {
            end(sub, cause)
          }
        },
      }
    },
  }
}
export function collectionTopic<E extends Entity>(
  def: CollectionTopicDef<E>,
  impl: { list(): E[] },
): TopicHandler {
  return topic<Record<string, never>, { items: E[] }, CollectionDelta<Entity>>(def, {
    snapshot: () => ({ items: impl.list() }),
    delta: (_, batch) => collectDelta(batch.ops, def.collection),
  })
}
export function collectionQueryTopic<P, E extends Entity>(
  def: CollectionQueryTopicDef<P, E>,
  impl: { page(params: P, ctx: CallContext): CollectionPage<E> },
): TopicHandler {
  return topic<P, CollectionPage<E>, CollectionDelta<Entity>>(def, {
    snapshot: (params, ctx) => impl.page(params, ctx),
    // match sees the parsed entity, as the snapshot does. The delta keeps the raw one:
    // topic() validates it, and parsing twice would apply transforms twice.
    delta: (params, batch) =>
      collectDelta(batch.ops, def.collection, (entity) =>
        def.match(params, validate(def.entity, entity, 'internal')),
      ),
  })
}
