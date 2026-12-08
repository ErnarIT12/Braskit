import type { StoreApi } from 'zustand/vanilla'
import type { RpcClient } from '@braskit/rpc'
import type { Entity, CollectionTopicDef, DomainCommandDef, CommandAck } from '@braskit/contracts'
import { createConnection, type SessionOptions, type ConnectionState } from './connection.ts'
import { createCollection, type CollectionStore, type OptimisticPatch } from './collections.ts'
export interface ClientSession {
  connection: StoreApi<ConnectionState>
  rpc: RpcClient
  reconnectNow(): void
  dispose(): void
  dispatch<I, R>(
    def: DomainCommandDef<I, R>,
    input: I,
    options?: { optimistic?: OptimisticPatch[] },
  ): Promise<CommandAck & R>
  collection<E extends Entity>(topic: CollectionTopicDef<E>): CollectionStore<E>
}
export function createClientSession(options: SessionOptions): ClientSession {
  const transport = createConnection(options)
  const cache = new Map<string, ReturnType<typeof createCollection<Entity>> & { ended: boolean }>()
  transport.connection.subscribe((next, prev) => {
    if (
      next.status === 'reconnecting' ||
      (prev.status === 'open' && next.status === 'connecting')
    ) {
      for (const { store, ended } of cache.values()) {
        if (!ended && store.getState().status === 'ready') store.setState({ status: 'stale' })
      }
    }
  })
  return {
    ...transport,
    async dispatch(def, input, settings) {
      const undo: (() => void)[] = []
      try {
        for (const patch of settings?.optimistic ?? []) {
          const entry = cache.get(patch.topic)
          if (entry) undo.push(entry.layer(patch.change))
        }
        return await transport.rpc.call(def, { commandId: options.newId(), input })
      } finally {
        for (const remove of undo) remove()
      }
    },
    collection<E extends Entity>(topic: CollectionTopicDef<E>) {
      let entry = cache.get(topic.name)
      if (!entry) {
        entry = { ...createCollection<Entity>(), ended: false }
        cache.set(topic.name, entry)
        const subscription = entry
        const { store, snapshot, delta } = entry
        transport.rpc.subscribe(
          topic,
          {},
          {
            snapshot,
            delta,
            resumed() {
              store.setState({ status: 'ready' })
            },
            end(error) {
              // Keep the cached store after the server ends its subscription.
              subscription.ended = true
              store.setState(error ? { status: 'error', error } : { status: 'stale' })
            },
          },
        )
      }
      // Each topic name identifies one entity schema on the wire.
      return entry.store as unknown as CollectionStore<E>
    },
  }
}
