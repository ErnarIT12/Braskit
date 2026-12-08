import type {
  Entity,
  CollectionTopicDef,
  CollectionSnapshot,
  CollectionDelta,
  RpcError,
} from '@braskit/contracts'
import { createStore, type StoreApi } from 'zustand/vanilla'
export type CollectionState<E> = {
  status: 'loading' | 'ready' | 'stale' | 'error'
  seq: number
  ids: readonly string[]
  byId: Readonly<Record<string, E>>
  error?: RpcError
}
export type CollectionStore<E> = StoreApi<CollectionState<E>>
export const selectIds = <E>(state: CollectionState<E>) => state.ids
export const selectEntity =
  (id: string) =>
  <E>(state: CollectionState<E>): E | undefined =>
    state.byId[id]
export function createCollection<E extends Entity>() {
  const base = new Map<string, E>()
  const store = createStore<CollectionState<E>>(() => ({
    status: 'loading',
    seq: 0,
    ids: [],
    byId: Object.create(null) as Record<string, E>,
  }))
  const layers = new Map<object, Change<E>>()
  function publish(seq: number, status = store.getState().status) {
    const visible = layers.size ? new Map(base) : base
    for (const layer of layers.values()) apply(visible, layer)
    const order = [...visible.keys()]
    const previous = store.getState().ids
    const ids =
      previous.length === order.length && previous.every((id, index) => id === order[index])
        ? previous
        : order
    const byId: Record<string, E> = Object.create(null) as Record<string, E>
    for (const [id, value] of visible) byId[id] = value
    store.setState({ status, seq, ids, byId })
  }
  return {
    store,
    layer(change: Change<E>) {
      const key = {}
      layers.set(key, change)
      publish(store.getState().seq)
      return () => {
        layers.delete(key)
        publish(store.getState().seq)
      }
    },
    snapshot({ items }: CollectionSnapshot<E>, seq: number) {
      base.clear()
      for (const item of items) base.set(item.id, item)
      publish(seq, 'ready')
    },
    delta(change: CollectionDelta<E>, seq: number) {
      apply(base, change)
      publish(seq, 'ready')
    },
  }
}
type Change<E> = { upsert?: E[]; remove?: string[] }
export type OptimisticPatch = { readonly topic: string; readonly change: Change<Entity> }
export function optimistic<E extends Entity>(
  topic: CollectionTopicDef<E>,
  change: Change<E>,
): OptimisticPatch {
  return { topic: topic.name, change }
}
function apply<E extends Entity>(target: Map<string, E>, change: Change<E>) {
  for (const item of change.upsert ?? []) target.set(item.id, item)
  for (const id of change.remove ?? []) target.delete(id)
}
